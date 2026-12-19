import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import type { ImageEndpoints } from "./images"
import { apiError, networkError, readJson, responseError } from "./errors"
import { sourceLink } from "./search"
import { readEvents } from "./sse"
import { createToolRun, inOutputOrder, maxRounds, mergeArguments, replayCall, type Post } from "./tools"

type Item = {
  type: string
  error?: unknown
  id?: string
  namespace?: string
  name?: string
  arguments?: string | null
  call_id?: string
  content?: { text?: string; refusal?: string; annotations?: unknown[] }[]
  summary?: { text?: string }[]
  status?: string
}
type Event = {
  type?: string
  status?: string
  error?: unknown
  delta?: string
  annotation?: unknown
  part?: { annotations?: unknown[] }
  arguments?: unknown
  output_index?: number
  item_id?: string
  item?: Item
  response?: { error?: unknown; output?: Item[]; status?: string; code?: string; message?: string }
}

function baseBody(options: ChatRequest) {
  const { messages, model, temperature, effort } = options
  const input: object[] = messages.map(({ role, content }) => ({
    role, content: typeof content === "string" ? content : content.map(part =>
      part.type === "text" ? { type: "input_text", text: part.text } :
        { type: "input_image", image_url: part.image_url.url }),
  }))
  return {
    model, input, stream: true, store: false, temperature,
    reasoning: effort ? { effort, summary: "auto" } : undefined,
  }
}

export function responseBody(options: ChatRequest) {
  return { ...baseBody(options), ...createToolRun(options).parameters() }
}

async function* events(res: Response, signal: AbortSignal): AsyncGenerator<Event> {
  if (!res.ok) throw await responseError(res)
  if (res.headers.get("content-type")?.includes("application/json")) {
    const payload = await readJson(res)
    if (payload?.error || payload?.status === "failed" && (payload.code || payload.message)) {
      yield { type: "response.failed", response: payload }
      return
    }
    if (!Array.isArray(payload?.output)) throw apiError(payload, res.status)
    yield { type: "response.completed", response: payload }
    return
  }
  if (!res.body) throw new ApiError("server", "没有收到响应内容。", res.status)
  yield* readEvents(res.body, signal, res.status)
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

function collect(items: Map<number, Item>, event: Event) {
  const { item, type, output_index, item_id } = event
  if (output_index !== undefined && (!Number.isSafeInteger(output_index) || output_index < 0) &&
      (item?.type === "function_call" || type?.startsWith("response.function_call_arguments."))) {
    throw new ApiError("server", "工具调用格式有误。")
  }
  const id = item?.id ?? item_id
  const index = output_index ?? (id ? [...items].find(([, value]) => value.id === id)?.[0] : undefined)
  if (item && (type === "response.output_item.added" || type === "response.output_item.done")) {
    const position = index ?? items.size
    items.set(position, mergeItem(items.get(position), item))
    return
  }
  if (type !== "response.function_call_arguments.delta" && type !== "response.function_call_arguments.done") return
  const call = index !== undefined ? items.get(index) : undefined
  if (call?.type === "function_call") {
    if (id && call.id && id !== call.id) throw new ApiError("server", "工具调用信息不一致，已停止。")
    call.arguments = event.arguments !== undefined ? mergeArguments(call.arguments, event.arguments) :
      mergeArguments(call.arguments, event.delta, true)
  }
}

function messageParts(item: Item) {
  return Array.isArray(item.content) ? item.content.filter(Boolean) : []
}

// 渠道可能只在中途提供来源。逐条收集，以同一编号的失败状态覆盖先前的搜索进度。
function trackSearch(tools: ReturnType<typeof createToolRun>) {
  const calls = new Map<string | number, ApiError | null>()
  const ids = new Map<number, string>()
  const citationsByUrl = new Map<string, unknown>()

  function record(status: number, item?: Item, event?: Event, index = event?.output_index) {
    const explicit = item?.id ?? event?.item_id
    if (explicit && index !== undefined) {
      ids.set(index, explicit)
      const previous = calls.get(index)
      if (previous && !calls.get(explicit)) calls.set(explicit, previous)
      calls.delete(index)
    }
    const id = explicit ?? (index === undefined ? "" : ids.get(index) ?? index)
    const state = item?.status ?? event?.status ?? event?.type?.split(".").at(-1)
    const error = item?.error ?? event?.error
    if (error) calls.set(id, apiError(error, status))
    else if (state && ["failed", "cancelled", "canceled", "incomplete"].includes(state)) {
      if (!calls.get(id)) calls.set(id, new ApiError("server", "搜索失败，无法确认已联网。", status))
    } else if (!calls.has(id)) calls.set(id, null)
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
      if (source) yield { source }
    }
  }

  function finish() {
    const error = [...calls.values()].find(e => e !== null)
    // 无编号进度不能抵消明确失败。另一个编号的成功调用和安全的来源均可独立确认。
    if (citationsByUrl.size || [...calls].some(([id, failure]) => !failure && (id !== "" || !error))) tools.searched()
    else return error
  }

  function replay(text: string) {
    return { type: "message", role: "assistant", content: [
      { type: "output_text", text, annotations: [...citationsByUrl.values()] },
    ] }
  }
  const failed = (id: string | undefined, index: number) => !!calls.get(id ?? ids.get(index) ?? index)
  return { record, citations, finish, replay, failed }
}

export async function* streamResponses(options: ChatRequest, post: Post, search?: Post, images?: ImageEndpoints): AsyncGenerator<ChatDelta> {
  const tools = createToolRun(options, search, images)
  const base = baseBody(options)
  const signal = options.signal
  for (let round = 1; round <= maxRounds; round++) {
    signal.throwIfAborted()
    if (round === maxRounds && tools.tryingFallback) {
      const notice = tools.failFallback(new Error("已到最后一轮，无法再调用自带搜索。"))
      if (notice) yield notice
      signal.throwIfAborted()
    }
    const items = new Map<number, Item>()
    let output: Item[] = []
    let text = ""
    let reasoning = false
    let completed = false
    let rejected = false
    let searching = false
    let res: Response | undefined
    const searchRound = trackSearch(tools)
    const body = { ...base, input: tools.replay(base.input), ...tools.parameters(round) }
    try {
      res = await post(body)
      for await (const event of events(res, signal)) {
        const type = event.type
        const hosted = type?.startsWith("response.web_search_call.") || event.item?.type === "web_search_call"
        const response = event.response
        if (event.error && !hosted || type === "error" || type === "response.failed" || response?.error ||
            response?.status === "failed" && (response.code || response.message)) {
          rejected = true
          const detail = response?.error || !event.error && (response?.code || response?.message) ? response : event
          throw apiError(detail, res.status)
        }
        if (type === "response.incomplete" || type === "response.cancelled" ||
            type === "response.completed" && event.response?.status && event.response.status !== "completed") {
          throw new ApiError("server", "回复未完成，已保留收到的内容。", res.status)
        }
        if (typeof event.delta === "string" && event.delta) {
          if (type === "response.output_text.delta" || type === "response.refusal.delta") {
            text += event.delta
            yield { text: event.delta }
          }
          if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
            reasoning = true
            yield { reasoning: event.delta }
          }
        }
        if (event.annotation) yield* searchRound.citations([event.annotation])
        if (event.part?.annotations) yield* searchRound.citations(event.part.annotations)
        if (event.item?.type === "message") {
          for (const part of messageParts(event.item)) yield* searchRound.citations(part.annotations)
        }
        if (hosted) {
          searchRound.record(res.status, event.item, event)
          if (!searching && !text) {
            searching = true
            yield { searching: "网页" }
          }
        }
        if (searching && (text || type === "response.completed")) {
          searching = false
          yield { searching: "" }
        }
        collect(items, event)
        if (type === "response.completed") {
          completed = true
          const final = event.response?.output
          if (final !== undefined && !Array.isArray(final)) throw new ApiError("server", "对话响应格式有误。", res.status)
          // 只有缺失或明确的空数组才沿用分片。损坏项保留位置，禁止恢复该位置的旧调用。
          output = final?.length ? final.map((item, index) =>
            typeof item?.type === "string" ? mergeItem(items.get(index), item) : { type: "" }
          ) : inOutputOrder(items)
          break
        }
      }
      if (signal.aborted) return
      if (!completed) throw new ApiError("server", "对话未完整返回，请重试或检查模型的对话接口。", res.status)
    } catch (cause) {
      if (signal.aborted || !tools.tryingFallback) throw cause
      const error = !res && cause instanceof TypeError ? networkError(cause) : cause
      if (!(error instanceof ApiError) || error.status === 413 ||
          !["network", "server", "model", "rate"].includes(error.kind)) throw error
      const notice = tools.failFallback(error)
      if (!notice) throw error
      yield notice
      // 只有首次回退被服务端明确拒绝，或请求前网络失败时才继续。中断的流和已有正文不能重放。
      if (text || res?.ok && !rejected || !error.status && error.kind !== "network") throw error
      continue
    }
    const calls = output.filter(item => item.type === "function_call")
    if (calls.some(call => call.status && call.status !== "completed")) {
      throw new ApiError("server", "工具调用未完整返回，请重试。", res.status)
    }
    let answer = text
    for (const [index, item] of output.entries()) {
      if (item.type === "web_search_call") searchRound.record(res.status, item, undefined, index)
      if (item.type === "reasoning" && !reasoning) {
        for (const part of item.summary ?? []) if (part.text) yield { reasoning: part.text }
      }
      if (item.type !== "message") continue
      for (const part of messageParts(item)) {
        const content = part.text || part.refusal
        if (!text && typeof content === "string" && content) {
          answer += content
          yield { text: content }
        }
        yield* searchRound.citations(part.annotations)
      }
    }
    const searchError = searchRound.finish()
    if (!calls.length || searchError) {
      const notice = tools.failFallback(searchError)
      if (notice) {
        yield notice
        if (!answer && !calls.length) continue
      } else if (searchError) yield tools.failHosted(searchError)
    }
    // 自带搜索没有本机函数结果。只有本轮专门要求联网且已处理完搜索时，
    // 才给其余必用工具单独一轮，并给最终答复保留一轮。
    const resume = !calls.length && round + 1 < maxRounds && tools.pendingAfterSearch
    if (!calls.length && !resume || round === maxRounds && answer) {
      tools.finish(calls)
      if (!answer && !tools.hasImage) throw new ApiError("server", "模型未返回可显示的内容，请重试。", res.status)
      return
    }

    // store:false，只回放本次提问里续答必需的输出项，保留调用编号和加密推理状态。
    const results = calls.length ? yield* tools.execute(calls, round) : []
    for (const [index, { id, error: _error, ...item }] of output.entries()) {
      if (item.type === "function_call") base.input.push(replayCall(item))
      else if (item.type === "message" && !resume || item.type === "reasoning" ||
               item.type === "web_search_call" && !searchRound.failed(id, index)) base.input.push(item)
    }
    if (resume && answer) base.input.push(searchRound.replay(answer))
    for (const result of results) base.input.push({ type: "function_call_output", ...result })
  }
}
