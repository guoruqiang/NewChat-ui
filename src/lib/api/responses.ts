import { vendorOf } from "@/config/models"
import { parseUsage } from "@/features/usage/store"
import { IncompleteResponse } from "./errors"
import { ApiError, type ChatDelta, type ChatRequest, type WireMessage } from "@/lib/types"
import { compactionItem, compactionKey, compactionTrigger, isUnreadable, rememberPrompt, restoreOriginal } from "./compaction"
import { localImage, type ImageEndpoints } from "./images"
import { apiError, emptyResultError, isAbortError, isCallFailure, isFailure, limitError, networkError, readJson, ReportedNetworkError, responseError, toolError, type FailureFields } from "./errors"
import { sourceLink } from "./search"
import { readEvents } from "./sse"
import { createToolRun, inOutputOrder, maxRounds as chatRounds, mergeArguments, replayCall, type Post } from "./tools"

type Item = FailureFields & {
  type: string
  id?: string
  namespace?: string
  name?: string
  arguments?: string | null
  call_id?: string
  content?: { text?: string; refusal?: string; annotations?: unknown[] }[]
  summary?: { text?: string }[]
  /** 渠道自己画的图，base64。 */
  result?: string | null
  encrypted_content?: string
}
type Event = FailureFields & {
  type?: string
  delta?: string
  annotation?: unknown
  part?: { annotations?: unknown[] }
  arguments?: unknown
  output_index?: number
  item_id?: string
  summary_index?: number
  content_index?: number
  call_id?: string
  item?: Item
  response?: FailureFields & { output?: Item[]; usage?: unknown }
}

function inputItems(messages: readonly WireMessage[]) {
  const input: object[] = []
  for (const { role, content, compaction } of messages) input.push(compaction
    ? compactionItem(compaction, input.slice(Math.max(0, input.length - compaction.kept)), () => inputItems(compaction.original()))
    : { role, content: typeof content === "string" ? content : content.map(part =>
      part.type === "text" ? { type: "input_text", text: part.text } :
        { type: "input_image", image_url: part.image_url.url }) })
  return input
}

function baseBody(options: ChatRequest) {
  const { messages, model, temperature, effort } = options
  return {
    model, input: inputItems(messages), stream: true, store: false, temperature,
    reasoning: effort ? { effort, summary: "auto" } : undefined,
  }
}

export function responseBody(options: ChatRequest) {
  return { ...baseBody(options), ...createToolRun(options).parameters() }
}

const defaultPrompt = "你是通用聊天助手，遵循系统消息和用户的要求。"

/**
 * 开头的系统消息放进 instructions。OpenAI 的部分上游在缺少它时会塞进自己的默认说明，约 4,000 词元。
 * 没有系统消息时，轻度思考不带，思考量更大或对话压缩过时带一句简短说明。其他厂商仍用系统消息。
 */
function withInstructions({ input, ...body }: { input: object[] }, { model, effort }: ChatRequest, key?: string) {
  const items = input as { role?: string; content?: unknown }[]
  const lead = vendorOf(model) === "OpenAI" ? items.findIndex(item => item.role !== "system" || typeof item.content !== "string") : 0
  const parts = items.slice(0, Math.max(0, lead)).map(item => item.content as string)
  if (!parts.length && (key || vendorOf(model) === "OpenAI" && effort && effort !== "low")) parts.push(defaultPrompt)
  if (key) parts.push(rememberPrompt)
  return { ...body, input: input.slice(Math.max(0, lead)), instructions: parts.join("\n\n") || undefined, prompt_cache_key: key }
}

/**
 * 发送一轮。压缩结果读不了时上游没有执行，换回原文再发一次，此后的轮次也用原文。
 * 带 fresh 时请上游压缩，历史里已有压缩结果就沿用它的编号，否则换了上游就读不了。
 */
async function submit(post: Post, body: { input: object[] }, options: ChatRequest, { input = body.input, fresh }: { input?: object[]; fresh?: string } = {}) {
  const send = () => {
    const next = withInstructions(body, options, compactionKey(body.input) ?? fresh)
    return post(fresh ? { ...next, input: [...next.input, compactionTrigger] } : next)
  }
  try {
    return await send()
  } catch (error) {
    if (!isUnreadable(error) || !restoreOriginal(input)) throw error
    if (body.input !== input) restoreOriginal(body.input)
    return send()
  }
}

/** 官方压缩。上游没有执行压缩、直接回答时不返回结果。 */
export async function* compactResponses(options: ChatRequest, post: Post): AsyncGenerator<ChatDelta> {
  const base = baseBody(options)
  if (options.compact?.input) base.input = [...options.compact.input]
  const fresh = crypto.randomUUID()
  const res = await submit(post, base, options, { fresh })
  let done = false
  for await (const event of events(res, options.signal)) {
    const { type, response } = event
    const usage = parseUsage(response?.usage)
    if (usage) yield { usage }
    if (type === "error" || type === "response.failed" || isFailure(event) || isFailure(response)) throw apiError(response ?? event, res.status, event)
    // 已经开始写正文，说明当成了普通提问。不必等它写完。
    if (type === "response.output_text.delta") return
    for (const item of [event.item, ...response?.output ?? []]) {
      if (done || item?.type !== "compaction" || !item.encrypted_content || type === "response.output_item.added") continue
      done = true
      yield { compaction: { key: compactionKey(base.input) ?? fresh, id: item.id, data: item.encrypted_content } }
    }
    if (type === "response.completed") return
  }
  throw new IncompleteResponse("server", "压缩未完整返回，请重试。", res.status)
}

async function* events(res: Response, signal: AbortSignal, received?: (bytes: number) => void): AsyncGenerator<Event> {
  if (!res.ok) throw await responseError(res)
  if (res.headers.get("content-type")?.includes("application/json")) {
    const payload = await readJson(res)
    if (isFailure(payload) || !Array.isArray(payload?.output) && !isCallFailure(payload) && emptyResultError(res.status, payload)) {
      yield { type: "response.failed", response: payload }
      return
    }
    if (!Array.isArray(payload?.output)) throw apiError(payload, res.status)
    yield { type: "response.completed", response: payload }
    return
  }
  if (!res.body) throw new ApiError("server", "没有收到响应内容。", res.status)
  yield* readEvents(res.body, signal, res.status, received)
}

// 有的渠道只在 added 中给出函数名和调用编号，done 或 completed 仅给出其余字段。
function mergeItem(previous: Item | undefined, next: Item): Item {
  if (previous?.type !== "function_call" || next.type !== "function_call") return next
  for (const key of ["id", "call_id", "name", "namespace"] as const) {
    if (previous[key] && next[key] && previous[key] !== next[key]) {
      throw new ApiError("server", "工具调用信息不一致，已停止。")
    }
  }
  return { ...previous, ...next, arguments: mergeArguments(previous.arguments, next.arguments) }
}

type ArgumentState = { initial?: string | null; starts?: string[]; delta?: string | null; committed?: string | null }

// JSON 对象的字段顺序不影响参数值，数组的元素顺序仍有意义。
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false
  const entries = Object.entries(a)
  return entries.length === Object.keys(b).length &&
    entries.every(([key, value]) => Object.hasOwn(b, key) && sameJson(value, Reflect.get(b, key)))
}

// 只有增量允许尚未拼成完整 JSON。明确结束时的损坏参数不能再被后到的值覆盖。
function agrees(previous: string, value: string, partial = false) {
  if (previous === value) return true
  let parsed: unknown
  try { parsed = JSON.parse(previous) } catch { return partial }
  try { return sameJson(parsed, JSON.parse(value)) } catch { return false }
}

function commitArguments(state: ArgumentState, value: unknown) {
  if (state.committed === null || typeof value !== "string") state.committed = null
  else if (state.committed === undefined) state.committed = value
  else if (!agrees(state.committed, value)) state.committed = null
}

// added 和增量可能只有半段。仅当增量已经拼出完整 JSON 时，才将它与明确提交的值比较。
function resolveArguments(state: ArgumentState, original: Item["arguments"], final: Item["arguments"]) {
  if (state.delta === null || original !== undefined && typeof original !== "string") return null
  if (final !== undefined && final !== "") commitArguments(state, final)
  const value = state.committed !== undefined ? state.committed :
    original === state.initial ? state.delta ?? original : mergeArguments(state.delta, original)
  if (value && state.delta && !agrees(state.delta, value, true)) return null
  if (value && state.starts?.some(start => !agrees(start, value, true))) return null
  return value
}

// 参数可以先于函数项到达，同一调用也可能交替使用索引和编号。待输出项齐全再按原顺序关联。
function trackOutput(status: number) {
  const items = new Map<number, Item>()
  const pending: { event: Event; initial?: string | null; damaged: boolean }[] = []
  const rejections: { item: Item; event: Event }[] = []
  const completed: Item[] = []

  // 快照可能先给拒绝和编号，随后才补类型。只关联编号一致的函数，不按数组位置猜测。
  function matches(item: Item, other: { id?: string; call_id?: string }) {
    if (item.type !== "function_call") return false
    if (item.id && other.id && item.id !== other.id) return false
    if (item.call_id && other.call_id && item.call_id !== other.call_id) return false
    return !!(item.id && item.id === other.id || item.call_id && item.call_id === other.call_id)
  }

  function snapshot(item: Item, event: Event) {
    if (!isCallFailure(item)) {
      if (event.type !== "response.completed" && item?.type === "function_call" && item.status === "completed" &&
          item.arguments !== undefined && item.arguments !== "") completed.push(item)
      return false
    }
    if (item.type) return item.type === "function_call"
    if (!item.id && !item.call_id) return false
    for (const known of items.values()) if (matches(known, item)) return true
    rejections.push({ item, event })
    return false
  }

  function checkRejections(item: Item) {
    for (const failed of rejections) {
      if (matches(item, failed.item)) checkCall(failed.item, status, failed.event)
    }
  }

  function collect(event: Event, invalidType: boolean) {
    const { item, type, output_index, item_id } = event
    const args = type?.startsWith("response.function_call_arguments.")
    if (type && !args && !type.startsWith("response.output_item.") && item?.type !== "function_call") return
    const id = item?.id ?? item_id
    const callId = item?.call_id ?? event.call_id
    const index = output_index ?? (id || callId ? [...items].find(([, value]) =>
      value.type === "function_call" ? matches(value, { id, call_id: callId }) : id && value.id === id)?.[0] : undefined)
    const previous = index === undefined ? undefined : items.get(index)
    const target = item?.type ?? previous?.type
    if (args || target === "function_call") checkCall(item, status, event)
    if (output_index !== undefined && (!Number.isSafeInteger(output_index) || output_index < 0) &&
        (target === "function_call" || args)) throw new ApiError("server", "工具调用格式有误。", status)
    const damaged = invalidType && (event.arguments !== undefined || item?.arguments !== undefined || item?.type === "function_call")
    const outputItem = type === "response.output_item.added" || type === "response.output_item.done"
    const itemArgs = outputItem && target === "function_call" && item?.arguments !== undefined && item.arguments !== ""
    if (!target || args || damaged || itemArgs) {
      const linked = itemArgs && !id && !callId && index === undefined ? { ...event, output_index: items.size } : event
      pending.push({ event: linked, initial: previous?.arguments, damaged })
    }
    if (item && outputItem) {
      const position = index ?? items.size
      const merged = mergeItem(previous, !item.type && target === "function_call" ? { ...item, type: target } : item)
      checkRejections(merged)
      items.set(position, merged)
      return position
    }
  }

  function finish(final?: Item[]) {
    // 损坏项保留位置，禁止恢复该位置的旧调用。
    const output = final?.length ? new Map<number, Item>(final.map((item, index) => [
      index, typeof item?.type === "string" ? mergeItem(items.get(index), item) : { type: "" },
    ])) : items
    const byId = new Map([...output.values()].map(item => [item.id, item]))
    const byCall = new Map([...output.values()].map(item => [item.call_id, item]))
    const fragments = new Map<Item, ArgumentState>()
    for (const { event, initial, damaged } of pending) {
      const { type, output_index } = event
      const id = event.item?.id ?? event.item_id
      const callId = event.item?.call_id ?? event.call_id
      const item = output_index !== undefined ? output.get(output_index) :
        (id ? byId.get(id) : undefined) ?? (callId ? byCall.get(callId) : undefined)
      if (item?.type !== "function_call") continue
      if (output_index === undefined && !matches(item, { id, call_id: callId })) continue
      if (id && item.id && id !== item.id || callId && item.call_id && callId !== item.call_id) {
        throw new ApiError("server", "工具调用信息不一致，已停止。", status)
      }
      checkCall(event.item, status, event)
      const value = event.item?.arguments
      const itemArgs = (type === "response.output_item.done" || type === "response.output_item.added") && value !== undefined && value !== ""
      const args = (type === "response.function_call_arguments.done" || type === "response.function_call_arguments.delta") &&
        (event.arguments !== undefined || event.delta !== undefined)
      if (!damaged && !itemArgs && !args) continue
      const fragment: ArgumentState = fragments.get(item) ?? { initial }
      // 参数完成事件的空串是明确的无效参数，输出项里的空串则可作占位。
      if (damaged) fragment.committed = null
      else if (itemArgs && type === "response.output_item.added" && typeof value === "string") {
        fragment.initial = value
        fragment.starts ??= []
        fragment.starts.push(value)
      } else if (itemArgs) commitArguments(fragment, value)
      else if (event.arguments !== undefined && type === "response.function_call_arguments.done") {
        commitArguments(fragment, event.arguments)
      } else {
        const previous = fragment.delta === undefined ? fragment.initial : fragment.delta
        fragment.delta = event.arguments !== undefined ? mergeArguments(previous, event.arguments) :
          mergeArguments(previous, event.delta, true)
      }
      fragments.set(item, fragment)
    }
    for (const [index, item] of output) {
      checkRejections(item)
      const fragment = fragments.get(item)
      if (fragment) item.arguments = resolveArguments(fragment, item.arguments, final?.[index]?.arguments)
      // 快照仅用来核对，不替代实际调用的参数。
      for (const earlier of completed) {
        if (matches(item, earlier) && typeof item.arguments === "string" &&
            (typeof earlier.arguments !== "string" || !agrees(item.arguments, earlier.arguments))) item.arguments = null
      }
    }
    return inOutputOrder(output)
  }
  return { collect, finish, snapshot }
}

function messageParts(item: Item) {
  return Array.isArray(item.content) ? item.content.filter(Boolean) : []
}

function checkCall(item: Item | undefined, status: number, event: Event, final = false) {
  const phase = event.type?.split(".").at(-1)
  const unfinished = final && item?.status && item.status !== "completed"
  if (!unfinished && phase !== "error" && !isCallFailure({ status: phase }) && ![item, event, event.response].some(isCallFailure)) return
  const error = toolError(status, item, event.response, event)
  if (error.serverMessage) throw error
  throw new IncompleteResponse("server", "工具调用未完整返回，请重试。", status)
}

// 渠道可能只在中途提供来源。逐条收集，以同一编号的失败状态覆盖先前的搜索进度。
function trackSearch(tools: ReturnType<typeof createToolRun>) {
  const calls = new Map<string | number, ApiError | "progress" | "completed">()
  const ids = new Map<number, string>()
  const citationsByUrl = new Map<string, unknown>()
  let freshSource: ChatDelta["source"]
  let hadFailure = false
  const untyped = new Map<string | number, Event>()

  function rejectedEvent(event?: Event) {
    const phase = event?.type?.split(".").at(-1)
    return phase === "error" || isCallFailure({ status: phase }) || isCallFailure(event)
  }

  // 输出项可能先给拒绝，后给类型。只暂存能定位的拒绝，确认是检索后才计入联网结果。
  function defer(event: Event) {
    if (!event.type?.startsWith("response.output_item.") || event.item?.type || event.item?.call_id || event.call_id) return false
    if (!rejectedEvent(event) && !isCallFailure(event.item)) return false
    const key = event.item?.id ?? event.item_id ?? event.output_index
    if (key === undefined || key === "" || typeof key === "number" && (!Number.isSafeInteger(key) || key < 0)) return false
    untyped.set(key, event)
    return true
  }

  function isSearchEvent(event: Event) {
    if (event.type?.startsWith("response.web_search_call.")) return true
    if (!event.type?.startsWith("response.output_item.")) return false
    // 有明确类型或编号时不能把同一位置的其他消息或函数当成检索。
    if (event.item?.type) return event.item.type === "web_search_call"
    const id = event.item?.id ?? event.item_id
    const index = event.output_index
    // added 可能先只给位置，失败时才补编号。已有其他编号的位置不能重新绑定。
    if (id) return calls.has(id) || index !== undefined && calls.has(index)
    return index !== undefined && (ids.has(index) || calls.has(index))
  }

  function record(status: number, item?: Item, event?: Event, index = event?.output_index) {
    const explicit = item?.id ?? event?.item_id
    if (explicit && index !== undefined) {
      ids.set(index, explicit)
      const previous = calls.get(index)
      if (previous && (previous instanceof ApiError || !calls.has(explicit))) calls.set(explicit, previous)
      calls.delete(index)
    }
    const id = explicit ?? (index === undefined ? "" : ids.get(index) ?? index)
    const earlier = untyped.get(id) ?? (index !== undefined ? untyped.get(index) : undefined)
    if (earlier) {
      untyped.delete(id)
      if (index !== undefined) untyped.delete(index)
      event = earlier
      item = earlier.item
    }
    const phase = event?.type?.split(".").at(-1)
    const failed = calls.get(id) instanceof ApiError
    // 失败事件可能仍带着先前的进度或完成状态。检索子项的拒绝只影响这一编号。
    const rejected = rejectedEvent(event)
    const parts = rejected && !isCallFailure(item) ? [event, item] : [item, event]
    const denied = limitError(status, parts)
    if (denied || rejected || isCallFailure(item)) {
      hadFailure = true
      const error = denied ?? toolError(status, parts[0], parts[1])
      if (error.serverMessage) calls.set(id, error)
      else if (!failed) calls.set(id, new ApiError("server", "搜索失败，无法确认已联网。", status))
    } else if (!failed && [phase, item?.status, event?.status].includes("completed")) calls.set(id, "completed")
    else if (!calls.has(id)) calls.set(id, "progress")
  }

  function* citations(entries: unknown) {
    if (!Array.isArray(entries)) return
    for (const entry of entries) {
      const part = entry as { type?: string; url?: string; title?: string }
      if (part?.type !== "url_citation") continue
      const link = sourceLink(part.url, part.title)
      if (!link) continue
      citationsByUrl.set(link.url, entry)
      const source = tools.source(link)
      if (source) {
        freshSource ??= source
        yield { source }
      }
    }
  }

  // 有明确失败时，尚未完成的进度事件不能证明联网，即使失败事件没有编号。
  const confirmed = () => citationsByUrl.size > 0 || [...calls.values()].includes("completed")

  function error() {
    return [...calls.values()].find(value => value instanceof ApiError)
  }

  function finish() {
    const failure = confirmed() ? undefined : error()
    if (!failure && (citationsByUrl.size || calls.size)) tools.searched()
    return failure
  }

  // 同一轮的引用没有逐条关联到搜索调用，最多作为一章的检索依据。
  function evidence(round: number) {
    if (!freshSource) return
    for (const [id, status] of calls) {
      if (status === "completed") return { id: typeof id === "string" && id || "hosted-" + round, source: freshSource }
    }
  }

  function replay(text: string) {
    return { type: "message", role: "assistant", content: [
      { type: "output_text", text, annotations: [...citationsByUrl.values()] },
    ] }
  }
  function failed(id: string | undefined, index: number) {
    const state = calls.get(id ?? ids.get(index) ?? index)
    return state instanceof ApiError || hadFailure && state === "progress"
  }
  return { isSearchEvent, defer, record, citations, confirmed, error, finish, evidence, replay, failed }
}

// 有的渠道自带画图。模型不调用本站的工具，直接返回图片，正文里只留一个打不开的占位。
function trackImages(tools: ReturnType<typeof createToolRun>) {
  const seen = new Set<string>()
  let drawing = false
  let held = ""

  function* show(item?: Item): Generator<ChatDelta> {
    if (item?.type !== "image_generation_call") return
    const { result } = item
    if (typeof result === "string" && result) {
      if (seen.has(result)) return
      seen.add(result)
      drawing = false
      try {
        const image = localImage(result)
        tools.drawn()
        yield { drawing: false, image }
      } catch (error) {
        yield { drawing: false, activity: "图像生成不可用：" + (error as Error).message }
      }
    } else if (isCallFailure(item)) {
      const activity = "图像生成不可用：" + (toolError(200, item).serverMessage ?? "渠道未返回图像。")
      if (seen.has(activity)) return
      seen.add(activity)
      drawing = false
      yield { drawing: false, activity }
    } else if (!drawing && item.status !== "completed") {
      drawing = true
      yield { drawing: true }
    }
  }

  // 占位可能分几段到达，没收全时先留着，到结尾再放出。
  function text(delta: string, end = false) {
    if (!seen.size) return delta
    held = (held + delta).replace(/!\[[^\]\n]*\]\((?!https?:|data:)[^)\n]*\)/g, "")
    const open = end ? -1 : held.search(/!(\[[^\]\n]*(\](\([^)\n]*)?)?)?$/)
    const ready = open < 0 ? held : held.slice(0, open)
    held = held.slice(ready.length)
    return ready
  }
  return { show, text, get drawing() { return drawing } }
}

export async function* streamResponses(options: ChatRequest, post: Post, search?: Post, images?: ImageEndpoints,
  finishUsage?: () => Promise<void> | undefined): AsyncGenerator<ChatDelta> {
  const tools = createToolRun(options, search, images)
  const task = options.task
  const maxRounds = task?.rounds ?? chatRounds
  const base = baseBody(options)
  const signal = options.signal
  // 思考摘要按段返回，换段和换轮时空一行。
  let thought: string | undefined
  const think = (id: string, text: string) => {
    const gap = thought !== undefined && thought !== id
    thought = id
    return { reasoning: gap ? "\n\n" + text : text }
  }
  for (let round = 1; round <= maxRounds; round++) {
    signal.throwIfAborted()
    if (round === maxRounds && tools.tryingFallback) {
      const notice = tools.failFallback(new Error("已到最后一轮，无法再调用自带搜索。"))
      if (notice) yield notice
      signal.throwIfAborted()
    }
    let output: Item[] = []
    let text = ""
    let reasoning = false
    let completed: Event | undefined
    let rejected = false
    let searching = false
    let res: Response | undefined
    const searchRound = trackSearch(tools)
    const pictures = trackImages(tools)
    const params = task ? await task.before(round, base.input, tools) : tools.parameters(round)
    const body = { ...base, input: tools.replay(base.input), ...params }
    const offeredSearch = "tools" in body && Array.isArray(body.tools) && body.tools.some(tool => tool.type === "web_search")
    try {
      res = await submit(post, body, options, { input: base.input })
      const collected = trackOutput(res.status)
      for await (const event of events(res, signal, task?.received)) {
        // 缺失类型可出现在元数据帧。类型损坏时先检查明确拒绝，再阻止关联工具使用旧参数。
        const invalidType = event.type !== undefined && typeof event.type !== "string"
        if (invalidType) delete event.type
        const type = event.type
        const hosted = searchRound.isSearchEvent(event)
        const subitem = hosted || offeredSearch && searchRound.defer(event)
        const response = event.response
        if (type === "response.completed") {
          const usage = parseUsage(response?.usage)
          if (usage) yield { usage }
        }
        // 检索子事件只决定该次检索是否成功，同帧的 response 仍可独立拒绝整轮对话。
        const layers: unknown[] = [response]
        let failedCall: Item | undefined
        if (hosted) {
          const position = collected.collect(event, invalidType)
          searchRound.record(res.status, event.item, event, position)
        } else layers.push(event, event.item)
        if (Array.isArray(response?.output)) {
          for (const [index, item] of response.output.entries()) {
            if (collected.snapshot(item, hosted ? { response } : event)) failedCall ??= item
            if (item?.type !== "web_search_call") layers.push(item)
            else if (type === "response.completed" || isCallFailure(item)) searchRound.record(res.status, item, undefined, index)
          }
        }
        const denied = limitError(res.status, layers)
        if (denied) throw denied
        // 中途快照也可能明确拒绝某个函数，后续完成帧不能恢复这批调用。
        if (failedCall) checkCall(failedCall, res.status, hosted ? { response } : event)
        if (!hosted) {
          if (event.item?.type === "message" && isCallFailure(event.item)) throw apiError(event.item, res.status, response, event)
          collected.collect(event, invalidType)
        }
        if (isFailure(event) && !subitem || type === "error" || type === "response.failed" || isFailure(response)) {
          rejected = true
          const error = type === "response.failed" || isFailure(response)
            ? apiError(response, res.status, subitem ? undefined : event) : apiError(event, res.status)
          if (!error.serverMessage && response?.status === "failed") {
            throw new ApiError("server", "回复未完成，已保留收到的内容。", res.status)
          }
          throw error
        }
        if (type === "response.incomplete" || type === "response.cancelled" || type === "response.canceled" ||
            !subitem && isCallFailure(event) || isCallFailure(response) ||
            type === "response.completed" && response?.status && response.status !== "completed") {
          const error = apiError(response, res.status, subitem ? undefined : event)
          if (error.serverMessage) throw error
          throw new ApiError("server", "回复未完成，已保留收到的内容。", res.status)
        }
        if (typeof event.delta === "string" && event.delta) {
          if (type === "response.output_text.delta" || type === "response.refusal.delta") {
            const ready = pictures.text(event.delta)
            text += ready
            if (ready) yield { text: ready }
          }
          if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
            reasoning = true
            yield think([round, event.item_id ?? event.output_index, event.summary_index ?? event.content_index].join(), event.delta)
          }
        }
        if (event.annotation) yield* searchRound.citations([event.annotation])
        if (event.part?.annotations) yield* searchRound.citations(event.part.annotations)
        if (event.item?.type === "message") {
          for (const part of messageParts(event.item)) yield* searchRound.citations(part.annotations)
        }
        if (event.type?.startsWith("response.output_item.")) yield* pictures.show(event.item)
        if (hosted && !searching && !text) {
          searching = true
          yield { searching: "网页" }
        }
        if (searching && (text || type === "response.completed")) {
          searching = false
          yield { searching: "" }
        }
        if (type === "response.completed") {
          completed = event
          const final = event.response?.output
          if (final !== undefined && !Array.isArray(final)) {
            const error = emptyResultError(res.status, event.response, event)
            rejected = !!error
            throw error ?? new ApiError("server", "对话响应格式有误。", res.status)
          }
          output = collected.finish(final)
          for (const item of output) yield* pictures.show(item)
          const rest = pictures.text("", true)
          text += rest
          if (rest) yield { text: rest }
          if (pictures.drawing) yield { drawing: false }
          break
        }
      }
      if (signal.aborted) return
      if (!completed) throw new IncompleteResponse("server", "对话未完整返回，请重试。", res.status)
      for (const item of output) {
        if (item.type === "function_call") checkCall(item, res.status, completed, true)
        if (item.type === "message" && isCallFailure(item)) throw apiError(item, res.status, completed.response, completed)
      }
      const detail = emptyResultError(res.status, completed.response, completed)
      // 只有空消息、空白或失败搜索项时，完成帧和 response 可分别提供错误码与说明。
      if (detail && !text.trim() && !tools.hasImage && !searchRound.confirmed() && !output.some(item =>
        item.type === "function_call" || item.type === "message" && messageParts(item).some(part =>
          [part.text, part.refusal].some(value => typeof value === "string" && value.trim())))) {
        rejected = true
        throw detail
      }
    } catch (cause) {
      if (signal.aborted || isAbortError(cause) || cause instanceof ApiError && cause.kind === "auth" ||
          searchRound.confirmed()) throw cause
      const error = tools.tryingFallback && !res && cause instanceof TypeError ? networkError(cause) : cause
      const searchError = searchRound.error()
      // 只有回退被明确拒绝，或建立连接前网络失败时才可关闭搜索续答。已有正文、中断的流和可能已计费的请求不重发。
      const recoverable = tools.tryingFallback && error instanceof ApiError && error.status !== 413 && !/可能.*计费/.test(error.message) &&
        ["network", "server", "model", "rate"].includes(error.kind)
      if (recoverable && !text.trim() && (rejected || !res?.ok && (error.status || error.kind === "network"))) {
        const notice = searchError ? tools.failFallback(searchError, error) : tools.failFallback(error)
        if (!notice) throw error
        yield notice
        continue
      }
      // 错误栏显示整轮中断详情，搜索记录只补尚未显示的失败和状态。
      // 尚未输出正文时，网络连接可能在工具分片阶段中断，保留其 HTTP 状态和断线原因。
      const interrupted = recoverable && res?.ok && !rejected && !searchError && !error.serverMessage
      const reportNetwork = interrupted && !text.trim() && error.kind === "network"
      const notice = interrupted
        ? tools.failFallback(reportNetwork ? error : new Error("未完整返回，无法确认已联网。"))
        : tools.interruptedSearch(searchError, error)
      if (notice) yield notice
      if (reportNetwork && notice) throw new ReportedNetworkError(error)
      throw error
    } finally { await finishUsage?.() }
    const calls = output.filter(item => item.type === "function_call")
    const missingText = !text.trim()
    let answer = text
    for (const item of output) {
      if (item.type === "reasoning" && !reasoning) {
        for (const [index, part] of (item.summary ?? []).entries()) if (part.text) yield think([round, item.id, index].join(), part.text)
      }
      if (item.type !== "message") continue
      for (const part of messageParts(item)) {
        const raw = part.text || part.refusal
        const content = typeof raw === "string" && pictures.text(raw, true)
        if (missingText && content) {
          // 开头的空白可能已随分片发出，不能借此跳过只在完成消息中出现的正文。
          const remaining = text && answer === text && content.startsWith(text) ? content.slice(text.length) : content
          if (remaining) {
            answer += remaining
            yield { text: remaining }
          }
        }
        yield* searchRound.citations(part.annotations)
      }
    }
    const hasAnswer = !!answer.trim()
    const searchError = searchRound.finish()
    if (!calls.length || searchError) {
      const notice = tools.failFallback(searchError)
      if (notice) {
        yield notice
        if (!hasAnswer && !calls.length) continue
      } else if (searchError) yield tools.failHosted(searchError)
    }
    // 自带搜索没有本机函数结果。只为待完成章节或其余必用工具续答，给最终答复留一轮。
    if (task?.final && calls.length) throw new ApiError("server", "已达到任务上限，有步骤尚未完成。")
    const evidence = offeredSearch && task?.research && searchRound.evidence(round)
    const hosted = evidence && task.hostedSearch(evidence.id, evidence.source)
    const resume = !calls.length && (round + 1 < maxRounds && (tools.pendingAfterSearch || hosted) ||
      task && !task.final && await task.review())
    if (!calls.length && !resume || round === maxRounds && hasAnswer) {
      tools.finish(calls)
      if (!hasAnswer && !tools.hasImage) throw new ApiError("server", "模型未返回可显示的内容，请重试。", res.status)
      return
    }

    // store:false，只回放本次提问里续答必需的输出项，保留调用编号和加密推理状态。
    const results = !calls.length ? [] : task ? await task.execute(calls, tools) : yield* tools.execute(calls, round)
    for (const [index, { id, error: _error, ...item }] of output.entries()) {
      if (item.type === "function_call" || item.type === "web_search_call") {
        const { code: _code, message: _message, success: _success, ...call } = item
        if (item.type === "function_call") base.input.push(replayCall(call))
        else if (!searchRound.failed(id, index)) base.input.push(call)
      } else if (item.type === "message" && !resume || item.type === "reasoning") base.input.push(item)
      // 图片很大，不发回去。只让模型知道已经画过，避免接着做时又画一张。
      else if (item.type === "image_generation_call" && item.result) base.input.push({ role: "assistant", content: "［已生成图片，用户已看到］" })
    }
    if (resume && hasAnswer) base.input.push(searchRound.replay(answer))
    for (const result of results) base.input.push({ type: "function_call_output", ...result })
    await tools.appendImages(base.input)
    if (hosted) base.input.push({ role: "user", content: "本轮自带搜索已完成，resultCallId 为 " + evidence.id })
  }
}
