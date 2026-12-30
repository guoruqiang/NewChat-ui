import { parseUsage } from "@/features/usage/store"
import { IncompleteResponse } from "./errors"
import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import type { ImageEndpoints } from "./images"
import { apiError, emptyResultError, isCallFailure, limitError, readJson, responseError, type FailureFields } from "./errors"
import { parseDelta, readEvents } from "./sse"
import { createToolRun, inOutputOrder, maxRounds as chatRounds, mergeArguments, replayCall, type FunctionCall, type Post } from "./tools"

type ToolFragment = FailureFields & {
  index?: number; id?: string; type?: string; function?: FailureFields & { name?: string; arguments?: unknown }
}
type Message = FailureFields & { content?: string; reasoning_content?: string; tool_calls?: ToolFragment[] | null }
type Choice = Omit<FailureFields, "message"> & { delta?: Message; message?: Message; finish_reason?: string }
type Chunk = FailureFields & { type?: string; choices?: Choice[]; usage?: unknown }

function isObject(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// 名称和参数可以分片到达。参数值由工具执行器单独校验，以便模型纠正。
function validFragment(call: ToolFragment) {
  return isObject(call) &&
    (call.index == null || Number.isSafeInteger(call.index) && call.index >= 0) &&
    (call.type == null || call.type === "function") &&
    (call.id == null || typeof call.id === "string") &&
    (call.function === undefined || isObject(call.function) &&
      (call.function.name == null || typeof call.function.name === "string"))
}

// 先检查各层拒绝标志，再接收任何调用。后续正常结束的分片不能恢复已经被拒绝的操作。
function readChoice(chunk: Chunk, status: number, json = false) {
  const choice = chunk?.choices?.[0]
  const messages = [choice?.delta, choice?.message]
  const layers: unknown[] = [choice, chunk, ...messages]
  let malformed: unknown[] | undefined
  let failure: ApiError | undefined
  for (const message of messages) {
    if (message?.tool_calls == null) continue
    if (!Array.isArray(message.tool_calls)) {
      malformed ??= [message.tool_calls]
      continue
    }
    for (const call of message.tool_calls) {
      if (isCallFailure(call) || isCallFailure(call?.function)) {
        failure ??= apiError(call, status, call?.function, message, choice, chunk)
      }
      layers.push(call, call?.function)
      if (!validFragment(call)) malformed ??= [call, call?.function]
    }
  }
  const denied = limitError(status, layers)
  if (denied) throw denied
  if (failure) throw failure
  if (malformed || isCallFailure(choice) || isCallFailure(chunk) || messages.some(isCallFailure) || chunk?.type === "error" ||
      json && (!choice?.message || typeof choice.message !== "object")) {
    // 损坏的字符串或数组本身不是服务端说明。
    const error = apiError(choice, status, chunk, ...messages, ...(malformed ?? []).filter(isObject))
    if (malformed && !error.serverMessage) throw new ApiError("server", "工具调用格式有误。", status)
    throw error
  }
  const reason = choice?.finish_reason
  if (!reason || reason === "stop" || reason === "tool_calls") return { choice, chunk }
  // 有服务端说明时用原文，否则按结束原因说明。
  const interrupted = apiError(choice, status, chunk, ...messages)
  const notice = interrupted.serverMessage ?? cutoffs[reason]
  return { choice, chunk, notice, interrupted: interrupted.serverMessage || !notice ? interrupted : new ApiError("server", notice, status) }
}

const cutoffs: Record<string, string | undefined> = {
  length: "回答达到长度上限，可能不完整。", content_filter: "回答被渠道的内容过滤截断。",
}

async function* choices(res: Response, signal: AbortSignal, received?: (bytes: number) => void) {
  if (!res.ok) throw await responseError(res)
  if (res.headers.get("content-type")?.includes("application/json")) {
    yield readChoice(await readJson(res), res.status, true)
    return
  }
  if (!res.body) throw new ApiError("server", "没有收到响应内容。", res.status)
  for await (const chunk of readEvents(res.body, signal, res.status, received)) yield readChoice(chunk, res.status)
}

function collect(calls: Map<number, FunctionCall>, fragments: ToolFragment[], status: number) {
  for (const [position, fragment] of fragments.entries()) {
    const index = fragment.index ?? position
    const call = calls.get(index) ?? {}
    if (fragment.id && call.call_id && fragment.id !== call.call_id) {
      throw new ApiError("server", "工具调用编号不一致，已停止。", status)
    }
    if (fragment.id) call.call_id = fragment.id
    const name = fragment.function?.name
    if (name && call.name !== name) call.name = (call.name ?? "") + name
    call.arguments = mergeArguments(call.arguments, fragment.function?.arguments, true)
    calls.set(index, call)
  }
}

export async function* streamChatCompletions(options: ChatRequest, post: Post, search: Post, images?: ImageEndpoints,
  finishUsage?: () => Promise<void> | undefined): AsyncGenerator<ChatDelta> {
  const { model, signal, temperature, effort, task } = options
  const maxRounds = task?.rounds ?? chatRounds
  const tools = createToolRun(options, search, images)
  const messages: object[] = [...options.messages]
  for (let round = 1; round <= maxRounds; round++) {
    signal.throwIfAborted()
    const params = task ? await task.before(round, messages, tools) : tools.parameters(round)
    const res = await post({
      model, messages: tools.replay(messages), temperature, stream: true, stream_options: { include_usage: true }, store: false, reasoning_effort: effort, ...params,
    })
    const calls = new Map<number, FunctionCall>()
    let text = ""
    let reasoning = ""
    let finish: string | undefined
    let interruption: ApiError | undefined
    let cutoff: string | undefined
    let emptyError: ApiError | undefined
    let usageError: ApiError | undefined
    for await (const { choice, interrupted, notice, chunk } of choices(res, signal, task?.received)) {
      const usage = parseUsage(chunk?.usage)
      if (usage) yield { usage }
      const message = choice?.delta ?? choice?.message
      // 纯文字仍沿用原来的结束方式。只要出现调用，先前截断或过滤的结果就不能被 stop 覆盖。
      interruption ??= interrupted
      cutoff ??= notice
      if (interruption && (calls.size || message?.tool_calls?.length)) {
        if (interruption.serverMessage) throw interruption
        throw new IncompleteResponse("server", "工具调用未完整返回，请重试。", res.status)
      }
      if (choice?.finish_reason) finish = choice.finish_reason
      if (message?.tool_calls) collect(calls, message.tool_calls, res.status)
      const delta = parseDelta({ choices: [{ delta: message }] })
      if (!delta?.text?.trim() && !delta?.reasoning?.trim() && !message?.tool_calls?.length) {
        // 限额错误已在 readChoice 中处理。其他说明可能来自正常的元数据帧，等到整轮无内容时再采用。
        const detail = emptyResultError(res.status, choice, chunk, message)
        if (detail && !text.trim() && !reasoning.trim() && !calls.size) {
          // 只有用量帧含说明时保留它，否则优先显示对话本身的原因，与到达顺序无关。
          if (chunk.usage != null) usageError ??= detail
          else emptyError ??= detail
          continue
        }
      }
      if (!delta) continue
      text += delta.text ?? ""
      reasoning += delta.reasoning ?? ""
      yield delta
    }
    await finishUsage?.()
    if (signal.aborted) return
    const empty = !text.trim() && !reasoning.trim() && !(tools.hasImage && finish === "stop")
    const detail = emptyError ?? usageError
    if (empty && !calls.size && detail) throw detail
    if (calls.size ? finish !== "tool_calls" && finish !== "stop" : finish === "tool_calls") {
      throw new IncompleteResponse("server", "工具调用未完整返回，请重试。", res.status)
    }
    if (task && !task.lenient && (!finish && !res.headers.get("content-type")?.includes("application/json") || interruption))
      throw interruption ?? new ApiError("network", "对话未完整返回，请重试或检查模型的对话接口。", res.status)
    const batch = inOutputOrder(calls)
    if (task && !calls.size && !task.final && await task.review()) {
      if (text) messages.push({ role: "assistant", content: text })
      continue
    }
    if (task?.final && calls.size) throw new ApiError("server", "已达到任务上限，有步骤尚未完成。")
    if (!calls.size || round === maxRounds && text) {
      tools.finish(batch)
      if (empty) throw cutoff ? interruption : new ApiError("server", "模型未返回可显示的内容，请重试。", res.status)
      if (cutoff) yield { activity: cutoff }
      return
    }
    const results = task ? await task.execute(batch, tools) : yield* tools.execute(batch, round)
    messages.push({
      role: "assistant", content: text || null, reasoning_content: reasoning || undefined,
      tool_calls: batch.map(call => {
        const { name, arguments: args } = replayCall(call)
        return { id: call.call_id, type: "function", function: { name, arguments: args } }
      }),
    })
    for (const result of results) messages.push({ role: "tool", tool_call_id: result.call_id, content: result.output })
    await tools.appendImages(messages)
  }
}
