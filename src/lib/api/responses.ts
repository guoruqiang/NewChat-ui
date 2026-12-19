import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import type { ImageEndpoints } from "./images"
import { apiError } from "./errors"
import { readEvents } from "./sse"
import { createToolRun, inOutputOrder, maxRounds, mergeArguments, replayCall, type Post } from "./tools"

type Item = {
  type: string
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
  error?: unknown
  delta?: string
  annotation?: unknown
  arguments?: unknown
  output_index?: number
  item_id?: string
  item?: Item
  response?: { error?: unknown; output?: Item[]; status?: string }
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
  if (res.headers.get("content-type")?.includes("application/json")) {
    const payload = await res.json().catch(() => null)
    if (payload?.error || !Array.isArray(payload?.output)) throw apiError(payload)
    yield { type: "response.completed", response: payload }
    return
  }
  if (!res.body) throw new ApiError("server", "没有收到响应内容。")
  yield* readEvents(res.body, signal)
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

export async function* streamResponses(options: ChatRequest, post: Post, search?: Post, images?: ImageEndpoints): AsyncGenerator<ChatDelta> {
  const tools = createToolRun(options, search, images)
  const base = baseBody(options)
  const signal = options.signal
  function citation(value: unknown) {
    const part = value as { type?: string; url?: string; title?: string }
    if (part?.type === "url_citation") return tools.source(part.url, part.title)
  }
  for (let round = 1; round <= maxRounds; round++) {
    signal.throwIfAborted()
    const items = new Map<number, Item>()
    let output: Item[] = []
    let text = false
    let reasoning = false
    let completed = false
    let hosted = false
    for await (const event of events(await post({ ...base, input: tools.replay(base.input), ...tools.parameters(round) }), signal)) {
      if (event.error || event.type === "error") throw apiError(event)
      if (event.type === "response.failed" || event.response?.error) throw apiError(event.response)
      if (event.type === "response.incomplete" || event.type === "response.cancelled" ||
          event.type === "response.completed" && event.response?.status && event.response.status !== "completed") {
        throw new ApiError("server", "回复未完成，已保留收到的内容。")
      }
      const type = event.type
      if (typeof event.delta === "string" && event.delta) {
        if (type === "response.output_text.delta" || type === "response.refusal.delta") {
          text = true
          yield { text: event.delta }
        }
        if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
          reasoning = true
          yield { reasoning: event.delta }
        }
      }
      const source = citation(event.annotation)
      if (source) yield { source }
      // 对话接口自带的搜索由上游执行，这里只显示进度。
      if (type?.startsWith("response.web_search_call.") || event.item?.type === "web_search_call") {
        tools.searched()
        if (!hosted && !text) {
          hosted = true
          yield { searching: "网页" }
        }
      }
      if (hosted && (text || type === "response.completed")) yield { searching: "" }
      collect(items, event)
      if (type === "response.completed") {
        completed = true
        output = event.response?.output?.map((item, index) => mergeItem(items.get(index), item)) ?? []
        break
      }
    }
    if (signal.aborted) return
    if (!completed) throw new ApiError("server", "对话未完整返回，请重试或检查模型的对话接口。")
    if (!output.length) output = inOutputOrder(items)
    if (output.some(item => item.type === "web_search_call")) tools.searched()
    if (hosted) yield { searching: "" }
    const calls = output.filter(item => item.type === "function_call")
    if (calls.some(call => call.status && call.status !== "completed")) {
      throw new ApiError("server", "工具调用未完整返回，请重试。")
    }
    let answer = text
    for (const item of output) {
      if (item.type === "reasoning" && !reasoning) {
        for (const part of item.summary ?? []) if (part.text) yield { reasoning: part.text }
      }
      if (item.type !== "message") continue
      for (const part of item.content ?? []) {
        const content = part.text || part.refusal
        if (!text && content) {
          answer = true
          yield { text: content }
        }
        for (const entry of part.annotations ?? []) {
          const ref = citation(entry)
          if (ref) yield { source: ref }
        }
      }
    }
    if (!calls.length || round === maxRounds && answer) {
      tools.finish(calls)
      if (!answer && !tools.hasImage) throw new ApiError("server", "模型未返回可显示的内容，请重试。")
      return
    }

    // store:false，只回放本次提问里续答必需的输出项，保留调用编号和加密推理状态。
    const results = yield* tools.execute(calls, round)
    for (const { id: _id, ...item } of output) {
      if (item.type === "function_call") base.input.push(replayCall(item))
      else if (item.type === "message" || item.type === "reasoning" || item.type === "web_search_call") base.input.push(item)
    }
    for (const result of results) base.input.push({ type: "function_call_output", ...result })
  }
}
