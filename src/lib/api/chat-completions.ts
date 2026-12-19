import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import type { ImageEndpoints } from "./images"
import { apiError, isFailure, readJson, responseError, type FailureFields } from "./errors"
import { parseDelta, readEvents } from "./sse"
import { createToolRun, inOutputOrder, maxRounds, mergeArguments, replayCall, type FunctionCall, type Post } from "./tools"

type ToolFragment = FailureFields & { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: unknown } }
type Message = { content?: string; reasoning_content?: string; tool_calls?: ToolFragment[] }
type Chunk = FailureFields & { type?: string; choices?: { delta?: Message; message?: Message; finish_reason?: string }[] }

async function* chunks(res: Response, signal: AbortSignal): AsyncGenerator<Chunk> {
  if (!res.ok) throw await responseError(res)
  if (res.headers.get("content-type")?.includes("application/json")) {
    const value = await readJson(res)
    if (!value?.choices?.[0]?.message) throw apiError(value, res.status)
    yield value
    return
  }
  if (!res.body) throw new ApiError("server", "没有收到响应内容。", res.status)
  yield* readEvents(res.body, signal, res.status)
}

function collect(calls: Map<number, FunctionCall>, fragments: ToolFragment[], status: number) {
  for (const [position, fragment] of fragments.entries()) {
    if (isFailure(fragment)) throw apiError(fragment, status)
    const index = fragment.index ?? position
    if (!Number.isSafeInteger(index) || index < 0 || fragment.type && fragment.type !== "function") {
      throw new ApiError("server", "工具调用格式有误。")
    }
    const call = calls.get(index) ?? {}
    if (fragment.id && call.call_id && fragment.id !== call.call_id) {
      throw new ApiError("server", "工具调用编号不一致，已停止。")
    }
    if (fragment.id) call.call_id = fragment.id
    const name = fragment.function?.name
    if (name != null && typeof name !== "string") throw new ApiError("server", "工具调用格式有误。")
    if (name && call.name !== name) call.name = (call.name ?? "") + name
    call.arguments = mergeArguments(call.arguments, fragment.function?.arguments, true)
    calls.set(index, call)
  }
}

export async function* streamChatCompletions(options: ChatRequest, post: Post, search: Post, images?: ImageEndpoints): AsyncGenerator<ChatDelta> {
  const { model, signal, temperature, effort } = options
  const tools = createToolRun(options, search, images)
  const messages: object[] = [...options.messages]
  for (let round = 1; round <= maxRounds; round++) {
    signal.throwIfAborted()
    const res = await post({
      model, messages: tools.replay(messages), temperature, stream: true, store: false, reasoning_effort: effort, ...tools.parameters(round),
    })
    const calls = new Map<number, FunctionCall>()
    let text = ""
    let reasoning = ""
    let finish: string | undefined
    for await (const chunk of chunks(res, signal)) {
      if (isFailure(chunk) || chunk.type === "error") throw apiError(chunk, res.status)
      const choice = chunk.choices?.[0]
      const message = choice?.delta ?? choice?.message
      if (choice?.finish_reason) finish = choice.finish_reason
      if (message?.tool_calls) collect(calls, message.tool_calls, res.status)
      const delta = parseDelta({ choices: [{ delta: message }] })
      if (!delta) continue
      text += delta.text ?? ""
      reasoning += delta.reasoning ?? ""
      yield delta
    }
    if (signal.aborted) return
    if (calls.size ? finish !== "tool_calls" && finish !== "stop" : finish === "tool_calls") {
      throw new ApiError("server", "工具调用未完整返回，请重试。", res.status)
    }
    const batch = inOutputOrder(calls)
    if (!calls.size || round === maxRounds && text) {
      tools.finish(batch)
      if (!text && !reasoning && !(tools.hasImage && finish === "stop")) throw new ApiError("server", "模型未返回可显示的内容，请重试。", res.status)
      return
    }
    const results = yield* tools.execute(batch, round)
    messages.push({
      role: "assistant", content: text || null, reasoning_content: reasoning || undefined,
      tool_calls: batch.map(call => {
        const { name, arguments: args } = replayCall(call)
        return { id: call.call_id, type: "function", function: { name, arguments: args } }
      }),
    })
    for (const result of results) messages.push({ role: "tool", tool_call_id: result.call_id, content: result.output })
  }
}
