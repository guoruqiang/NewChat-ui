import { imageLimits } from "@/lib/image-data"
import { ApiError, type ChatDelta, type ChatRequest, type ChatTool, type ImageTask } from "@/lib/types"
import { isAbortError, redactApiKey } from "./errors"
import { imageFunctions, imageTasks, requestImage, type ImageEndpoints } from "./images"
import { parseCommands, readSearch, searchBody, sourceLink, webRun } from "./search"

export type Post = (body: object) => Promise<Response>
export type FunctionCall = { name?: string; namespace?: string; arguments?: string | null; call_id?: string }

export const maxRounds = 4
const maxCalls = 8
const useBuiltin = "独立搜索接口不可用，已改用对话接口自带的搜索，请直接搜索后回答。"
const noSearch = "联网搜索不可用。请说明未能联网，依据已有信息继续回答，不要编造来源。"
const noEvidence = "渠道未调用搜索工具，无法确认已联网。"

// 分片的到达顺序不一定等于调用顺序。执行上限和回放顺序都按协议中的索引计算。
export function inOutputOrder<T>(items: Map<number, T>) {
  return [...items.entries()].sort(([a], [b]) => a - b).map(([, value]) => value)
}

// null 标记非字符串参数。不能让数组在拼接时隐式变成有效 JSON，也不能用后续片段覆盖错误。
export function mergeArguments(previous: unknown, next: unknown, append = false) {
  if (previous !== undefined && typeof previous !== "string" || next !== undefined && typeof next !== "string") return null
  if (!next) return previous ?? next
  return append ? (previous ?? "") + next : next
}

const viewImage = {
  name: "view_image", strict: true, description: "仅在需要核对画面时按编号查看一张已有的图片，不会修改原图。",
  parameters: { type: "object", additionalProperties: false, required: ["image_id"], properties: { image_id: { type: "string" } } },
}

const localTools = [
  {
    name: "calculate", strict: true,
    description: "计算两个有限数字的加、减、乘或除。",
    parameters: {
      type: "object", additionalProperties: false, required: ["a", "b", "operation"],
      properties: {
        a: { type: "number" }, b: { type: "number" },
        operation: { type: "string", enum: ["add", "subtract", "multiply", "divide"] },
      },
    },
  },
  {
    name: "count_text", strict: true,
    description: "统计指定文字的字符数和非空白字符数。",
    parameters: {
      type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } },
    },
  },
] as const

function localOutput(item: FunctionCall) {
  const invalid = new ApiError("server", item.name === "count_text"
    ? "字数统计参数无效，请只传入字符串 text。"
    : "计算器参数无效，请只传入数字 a、b 和运算 operation，除数不能为零。")
  let args
  try {
    args = JSON.parse(item.arguments ?? "")
  } catch { throw invalid }
  const tool = localTools.find(t => t.name === item.name)
  if (!tool || !args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(key => !Object.hasOwn(tool.parameters.properties, key))) throw invalid
  if (item.name === "count_text" && typeof args.text === "string") {
    return `共 ${[...args.text].length} 个字符，去除空白后 ${[...args.text.replace(/\s/g, "")].length} 个字符`
  }
  if (item.name !== "calculate" || !Number.isFinite(args.a) || !Number.isFinite(args.b)) throw invalid
  const { a, b, operation } = args
  const result = operation === "add" ? a + b : operation === "subtract" ? a - b :
    operation === "multiply" ? a * b : operation === "divide" ? a / b : NaN
  if (!Number.isFinite(result)) throw invalid
  return String(result)
}

function searchArguments(value?: string) {
  let args: unknown
  try {
    args = JSON.parse(value ?? "")
  } catch {
    throw new ApiError("server", "无法解析联网搜索参数。")
  }
  return parseCommands(args)
}

function isWebRun(call: FunctionCall) {
  return call.namespace === "web" && call.name === "run" ||
    !call.namespace && (call.name === "web.run" || call.name === webRun.name)
}

// 兼容渠道返回的旧写法。续答只回放已声明的普通函数名，不把保留名称重新发给模型。
export function replayCall<T extends FunctionCall>(call: T) {
  const safe = typeof call.arguments === "string" ? call : { ...call, arguments: "{}" }
  if (!isWebRun(call)) return safe
  const { namespace: _namespace, ...rest } = safe
  return { ...rest, name: webRun.name }
}

export type Result = { call_id: string; output: string }
export type ToolRun = ReturnType<typeof createToolRun>

// 工作模式按轮接管工具声明和执行。普通聊天不创建驱动，协议回放仍由各自的解析器负责。
export interface TaskDriver {
  readonly research?: boolean
  rounds: number
  final: boolean
  before(round: number, input: object[], builtins: ToolRun): Promise<{ tools?: object[] }>
  hostedSearch(id: string, source: NonNullable<ChatDelta["source"]>): boolean
  execute(calls: FunctionCall[], builtins: ToolRun): Promise<Result[]>
  received(bytes: number): void
  clearIdleTimer(): void
  review(): Promise<boolean>
  /** 请求已交给后端，不再用本页的计时判断断线。 */
  hold?(): void
  /** 取回后回放普通聊天时，按普通聊天的规则判断是否完整。 */
  readonly lenient?: boolean
  /** 回放的这一轮之前已画好图片，没有文字也算完成。 */
  readonly drawn?: boolean
}

// 给用户和模型看的失败原因。带上状态码和服务端说明，方便对照渠道配置。服务端说明已在 errors.ts 里隐藏密钥。
function failure(error: unknown) {
  const status = error instanceof ApiError && error.status ? "HTTP " + error.status + " " : ""
  const message = error instanceof Error && error.message ? error.message : "未知错误"
  const detail = error instanceof ApiError && error.serverMessage !== message ? error.serverMessage : undefined
  return redactApiKey(status + message + (detail ?? "")).replace(/\s*\(request id: [^)]*\)/gi, "").slice(0, 300)
}

const searchFields = new Set(["external_web_access", ...Object.entries(webRun.parameters.properties)
  .flatMap(([name, field]) => "items" in field ? [name, ...Object.keys(field.items.properties)] : [name])])

// 某个搜索参数不受支持不代表此渠道缺少搜索接口。账号额度与上下文错误也不能改变长期偏好。
function searchUnsupported(error: unknown) {
  if (!(error instanceof ApiError) || error.kind === "context" || error.kind === "quota") return false
  if (error.status === 404 || error.status === 405) return true
  const message = (error.serverMessage ?? error.message).replace(/\s*\(request id: [^)]*\)/gi, "").trim()
  if (/does not support\s+\/v1\/alpha\/search\b|\/v1\/alpha\/search\s+(?:is\s+)?not supported\b/i.test(message)) return true
  if (/\b(?:parameters?|params?|filters?|arguments?|options?)\b/i.test(message) ||
      message.toLowerCase().match(/\w+/g)?.some(word => searchFields.has(word))) return false
  return /does not support|not supported/i.test(message)
}

// 完成顺序决定图片编号。若多张在下一次读取前都已完成，仍按实际完成顺序交付。
export async function* pool<T, R>(items: readonly T[], size: number, run: (item: T, index: number) => Promise<R>,
  allow: (running: number) => boolean = () => true) {
  const done: ({ index: number; value: R } | { error: unknown })[] = []
  let next = 0
  let running = 0
  let wake: (() => void) | undefined
  while (true) {
    while (next < items.length && running < size && allow(running)) {
      const index = next++
      running++
      void run(items[index], index).then(value => { done.push({ index, value }); wake?.() },
        error => { done.push({ error }); wake?.() })
    }
    if (!running) return
    if (!done.length) await new Promise<void>(resolve => { wake = resolve })
    wake = undefined
    running--
    const result = done.shift()!
    if ("error" in result) throw result.error
    yield result
  }
}

// 状态只在当前提问内共享。满足一次指定的要求后，后续轮次恢复自动选择。
export function createToolRun(options: ChatRequest, postSearch?: Post, images?: ImageEndpoints) {
  const enabled = new Set(options.enabledTools ?? ["web_search", "calculate", "count_text", "image_generation"])
  const pending = new Set<ChatTool>(options.requiredTools ?? (options.tool ? [options.tool] : []))
  const chat = options.protocol === "chat"
  const seen = new Set<string>()
  const completed = new Map<string, { name: string; result: Result }>()
  const successful = new Set<string>()
  const invalidTools = new Set<string>()
  let roundFunctions: Set<string> | undefined
  let requiredHosted = false
  let searchId = options.searchId
  let unavailable = false
  // 任务按用户限定逐轮关闭或恢复搜索。与渠道不可用分开记录，撤销限定后才能重新声明。
  let blocked = false
  // 仅在本问从独立搜索切到自带搜索后保留失败原因，直到有联网证据或明确失败。
  let builtin = !chat && !!options.builtinSearch
  let fallback: string | undefined
  let imageUnavailable = false
  let imageFailures = 0
  const budget = options.imageBudget ?? { images: 0, requests: 0, created: 0 }
  let generated = 0
  let imageLimit: number | undefined
  const refs = new Map((options.editableImages ?? []).map((ref, i) => [ref.id ?? "img" + (i + 1), ref]))
  let total = options.imageTotal ?? refs.size
  const shown = new Map<string, string>()
  let fresh: object | undefined
  let previews = 0
  let drew = false
  let hasImage = !!options.task?.drawn

  function source(link: NonNullable<ReturnType<typeof sourceLink>>) {
    if (seen.has(link.url)) return
    seen.add(link.url)
    return link
  }

  const references = () => options.attachmentsOnly?.()
    ? new Map([...refs].filter(([, ref]) => ref.current)) : refs

  function available(round = 1) {
    const required = pending.has("web_search") ? "web_search" : pending.has("local") ? "local" :
      pending.has("image_generation") ? "image_generation" : undefined
    const search = (!required || required === "web_search") && enabled.has("web_search") && !unavailable && !blocked
    const web = search && !builtin
    const hosted = search && builtin
    const local = !required || required === "local" ? localTools.filter(t => enabled.has(t.name)) : []
    // 搜索回退可能多占一轮。在最后一个工具轮一并提供剩下的必用组，仍逐项检查是否完成。
    const combine = round === maxRounds - 1 && required === "local" && pending.has("image_generation")
    const image = (!required || required === "image_generation" || combine) && enabled.has("image_generation") && !imageUnavailable
    const functions: { name: string }[] = [...(web ? [webRun] : []), ...local, ...(image ? imageFunctions(references(), options.imageModel, options.imageAgent) : [])]
    if (options.viewImages && references().size && !required) functions.push(viewImage)
    return { required, web, hosted, functions }
  }

  function parameters(round = 1) {
    const { required, web, hosted, functions } = available(round)
    // 流中收到搜索记录会改变 pending，只能影响下一轮，不能扩大本轮的执行权限。
    roundFunctions = new Set(functions.map(tool => tool.name))
    requiredHosted = round < maxRounds && hosted && required === "web_search"
    // 同批一次搜索已成功、另一次不受支持时，下一轮可能只提供其他必用工具。
    // 这轮的错误不能算作自带搜索失败，也不能触发回退重试。
    if (!hosted) fallback = undefined
    // 最后一轮只回放已有调用和结果，让模型直接回答。
    if (round >= maxRounds) return {}
    const tools: object[] = hosted ? [{ type: "web_search" }] : []
    for (const tool of functions) {
      tools.push(chat ? { type: "function", function: tool } : { type: "function", ...tool })
    }
    if (!tools.length) {
      if (required) throw new ApiError("server", "当前模型未启用该工具，请切换模型或关闭工具。")
      return {}
    }
    return {
      tools,
      ...(chat ? {} : { include: ["reasoning.encrypted_content"] }),
      ...(required ? {
        tool_choice: hosted ? { type: "web_search" } :
          chat && web ? { type: "function", function: { name: webRun.name } } : "required",
      } : {}),
    }
  }

  // 对话接口自带的搜索由上游执行。看到搜索记录或来源后，本次指定的搜索即视为完成。
  function searched() {
    pending.delete("web_search")
    fallback = undefined
  }

  function failFallback(error?: unknown, responseError?: ApiError): ChatDelta | undefined {
    if (!fallback) return
    const reason = error ? failure(error) : noEvidence
    const extra = responseError && failure(responseError)
    const activity = "联网搜索不可用。独立搜索：" + fallback + "。自带搜索：" + reason +
      (extra && extra !== reason ? "。对话接口：" + extra : "")
    unavailable = true
    fallback = undefined
    pending.delete("web_search")
    return { searching: "", activity }
  }

  function failHosted(error: ApiError, interrupted = false): ChatDelta {
    const activity = "自带搜索失败：" + failure(error)
    // 状态和脱敏说明均已在 activity 中。再次附加原说明会重复显示并带回请求编号。
    if (!interrupted && pending.has("web_search")) throw new ApiError("server", activity, error.status)
    unavailable = true
    return { searching: "", activity }
  }

  // 回复本身出错时保留其分类和操作，只补尚未显示的搜索原因。
  function interruptedSearch(error: ApiError | undefined, responseError: unknown): ChatDelta | undefined {
    const repeated = responseError instanceof ApiError && error?.serverMessage &&
      error.status === responseError.status && error.kind === responseError.kind && error.serverMessage === responseError.serverMessage
    if (error && !repeated) return failFallback(error) ?? failHosted(error, true)
    if (fallback) return { searching: "", activity: "独立搜索不可用：" + fallback }
  }

  function finish(calls: FunctionCall[] = []) {
    // 末轮正文中夹带的调用也要核对权限和编号，但不能再执行。
    if (calls.length) authorize(calls)
    if (pending.has("web_search")) throw new ApiError("server", noEvidence + "请换模型或关闭搜索。")
    if (pending.has("local")) throw new ApiError("server", "模型未调用指定的本机工具，请换模型或关闭工具。")
    if (pending.has("image_generation")) throw new ApiError("server", "渠道未返回图像，请换模型或关闭图像生成。")
  }

  function authorize(calls: FunctionCall[]) {
    const offered = roundFunctions ?? new Set(available().functions.map(tool => tool.name))
    roundFunctions = undefined
    const ids = new Map<string, string>()
    // 先检查整批，包括重复和超额的调用。上轮已执行的函数切换搜索方式后仍可取回自己的结果。
    return calls.map(call => {
      const id = call.call_id
      if (typeof id !== "string" || !id.trim()) throw new ApiError("server", "工具调用编号缺失。")
      const name = isWebRun(call) ? webRun.name : call.namespace ? undefined : call.name
      const previous = completed.get(id)
      if (!name || !offered.has(name) && previous?.name !== name) {
        throw new ApiError("server", "模型请求了未启用的工具，已停止。")
      }
      const owner = previous?.name ?? ids.get(id)
      if (owner && owner !== name) throw new ApiError("server", "不同工具使用了同一调用编号，已停止。")
      ids.set(id, name)
      return { id, name, call }
    })
  }

  function prepare(call: FunctionCall) {
    if (typeof call.arguments !== "string") throw new ApiError("server", "工具参数无效，请用 JSON 字符串传入参数。")
    if (isWebRun(call)) return { search: searchArguments(call.arguments) }
    if (call.name === viewImage.name) {
      let args
      try { args = JSON.parse(call.arguments) } catch { /* 非法参数交给模型修正 */ }
      const ref = references().get(args?.image_id)
      if (!ref || Object.keys(args).length !== 1) throw new ApiError("server", "图片编号无效，请重新指定图片。")
      return { view: { id: String(args.image_id), image: ref.image } }
    }
    const draw = imageTasks(call, references(), options)
    if (draw) return { draw }
    return { label: call.name === "calculate" ? "计算器" : "字数统计", output: localOutput(call) }
  }

  async function* execute(calls: FunctionCall[], round: number): AsyncGenerator<ChatDelta, Result[]> {
    options.signal.throwIfAborted()
    if (round >= maxRounds) throw new ApiError("server", "模型请求了未启用的工具，已停止。")
    const scheduled = new Map<string, Result>()
    const results: Result[] = []
    const tasks = []
    // 在发出任何请求前按本轮声明校验参数。只有实际安排执行的调用才占用编号。
    for (const [index, { id, name, call }] of authorize(calls).entries()) {
      if (index >= maxCalls) {
        results.push({ call_id: id, output: "超出上限未执行" })
        continue
      }
      const previous = completed.get(id)?.result ?? scheduled.get(id)
      if (previous) {
        results.push(previous)
        continue
      }
      let task
      try {
        task = prepare(call)
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        const detail = error.message.includes("参数无效") ? error.message : "参数无效。" + error.message
        if (invalidTools.has(name)) throw new ApiError("server", "工具参数连续两次无效，已停止调用。" + error.message)
        invalidTools.add(name)
        results.push({ call_id: id, output: detail })
        continue
      }
      invalidTools.delete(name)
      // 同批重复编号共享同一个结果，执行后一次填入所有对应位置。
      const result = { call_id: id, output: "" }
      scheduled.set(id, result)
      results.push(result)
      tasks.push({ name, result, task })
    }
    for (const { name, result, task } of tasks) {
      options.signal.throwIfAborted()
      result.output = yield* invoke(task, result.call_id)
      completed.set(result.call_id, { name, result })
    }
    return results
  }

  async function* drawImages(tasks: ImageTask[], id: string): AsyncGenerator<ChatDelta, string> {
    pending.delete("image_generation")
    const batch = tasks.length > 1
    const creating = batch || !tasks[0].images
    if (creating && !options.imageAgent) {
      // 兼容单次必用工具的四轮流程。只有第一次声明的 count 生效。
      imageLimit ??= tasks[0].count ?? 1
      if (generated >= imageLimit) return generated === 1 ? "本次已生成一张" : "本次已生成 " + generated + " 张"
    }
    drew = true
    const unavailable = "图像生成不可用。请说明未能生成图片，继续回答，不要编造图片或链接。"
    const exhausted = "已达到本问上限，未执行。"
    const results: { index: number; error?: string; image_id?: string }[] = tasks.map((_, i) => ({ index: i + 1 }))
    const canRun = (running: number) => !imageUnavailable && !options.signal.aborted && options.allowImage?.() !== false &&
      (!options.imageAgent || budget.images + running < imageLimits.images && budget.requests < imageLimits.imageRequests &&
        (!creating || budget.created + running < (options.imageOptions?.count ?? imageLimits.images)))
    if (!canRun(0)) return imageUnavailable ? unavailable : exhausted
    let fatal: unknown
    const run = async (task: ImageTask, index: number) => {
      try {
        if (options.imageAgent) {
          budget.requests++
          options.imageProgress?.(id)
        }
        const value = await requestImage({ ...task, callId: id, ...batch && { index, batchSize: tasks.length } }, options.imageAgent ? { ...options, imageBudget: budget } : options, images)
        return { value }
      } catch (error) {
        if (isAbortError(error) || options.signal.aborted || error instanceof ApiError && error.kind === "auth") {
          if (!fatal || error instanceof ApiError && error.kind === "auth") fatal = error
          imageUnavailable = true
        }
        return { error }
      }
    }
    let output = unavailable
    yield { drawing: true }
    options.signal.throwIfAborted()
    for await (const { index, value: done } of pool(tasks, imageLimits.imageParallel, run, canRun)) {
      if (fatal || options.signal.aborted) continue
      const item = results[index]
      if (done.value) {
        const result = done.value
        let imageId
        if (result.image) {
          imageId = "img" + (++total)
          if (options.viewImages) shown.set(imageId, result.image)
          refs.set(imageId, { image: result.image, role: "assistant", current: true })
        } else imageId = "临时图片" + (++previews) + "（仅可预览，未保存到本机）"
        imageFailures = 0
        hasImage = true
        if (creating) generated++
        if (options.imageAgent) {
          budget.images++
          if (creating) budget.created++
          options.imageProgress?.(id, { index, id: imageId })
        }
        successful.add(id)
        item.image_id = imageId
        const remaining = creating ? (options.imageAgent ? (options.imageOptions?.count ?? budget.created) - budget.created
          : (imageLimit ?? 1) - generated) : 0
        output = "已生成 " + imageId + (remaining
          ? "。还可生成 " + remaining + " 张，请按用户要求每张分别调用，使用不同编号。"
          : "。图片已展示，请用一两句话回应。")
        yield { drawing: false, ...result }
      } else {
        const error = done.error
        imageUnavailable ||= ++imageFailures >= 2 || error instanceof ApiError &&
          (error.kind === "quota" || error.kind === "model" || error.status === 404 || error.status === 405 ||
            error.kind === "network" && /可能.*计费/.test(error.message))
        const detail = failure(error)
        item.error = detail
        output = imageUnavailable ? unavailable + "原因：" + detail : "这一张未生成。原因：" + detail + "。可调整提示词后重试一次，或向用户说明。"
        yield { drawing: false, activity: "图像生成不可用：" + (batch ? "#" + (index + 1) + " " : "") + detail }
      }
    }
    if (fatal) throw fatal
    options.signal.throwIfAborted()
    for (const item of results) if (!item.image_id && !item.error) item.error = imageUnavailable ? unavailable : exhausted
    return batch ? JSON.stringify(results) : output
  }

  async function* invoke(task: ReturnType<typeof prepare>, id: string): AsyncGenerator<ChatDelta, string> {
    if (task.view) {
      drew = true
      shown.set(task.view.id, task.view.image)
      successful.add(id)
      return "已请求查看 " + task.view.id
    }
    if (task.draw) return yield* drawImages(task.draw, id)
    if (!task.search) {
      pending.delete("local")
      successful.add(id)
      yield { activity: task.label + " · " + task.output }
      return task.output
    }
    if (unavailable || blocked) return noSearch
    // 同批前一个调用已触发切换，必用要求留给下一轮自带搜索。
    if (builtin) return useBuiltin
    yield { searching: task.search.keyword }
    options.signal.throwIfAborted()
    try {
      if (!postSearch) throw new ApiError("server", "未配置搜索接口。")
      searchId ??= crypto.randomUUID()
      const res = await postSearch(searchBody(options, searchId, task.search.commands))
      const data = await readSearch(res)
      options.signal.throwIfAborted()
      searched()
      successful.add(id)
      for (const link of data.sources) {
        const ref = source(link)
        if (ref) yield { source: ref }
      }
      yield { searching: "" }
      return data.output
    } catch (error) {
      if (isAbortError(error) || options.signal.aborted || error instanceof ApiError && error.kind === "auth") throw error
      const detail = failure(error)
      if (!chat && searchUnsupported(error)) {
        builtin = true
        fallback = detail
        options.onSearchMode?.("builtin")
        yield { searching: "" }
        return useBuiltin
      }
      unavailable = true
      pending.delete("web_search")
      yield { searching: "", activity: "联网搜索不可用：" + detail }
      return noSearch + "原因：" + detail
    }
  }

  // 只在紧接着的核对轮发送缩略图，原图不写入工具结果、检查点和调用记录。
  async function appendImages(messages: object[]) {
    if (!shown.size) return
    const content: object[] = []
    const text = (value: string) => ({ type: chat ? "text" : "input_text", text: value })
    for (const [id, image] of shown) {
      options.signal.throwIfAborted()
      if (!references().has(id)) continue
      try {
        const { rasterize } = await import("@/lib/image-canvas")
        const url = await rasterize(image, { type: "webp", side: 1024 })
        content.push(text(id + " 的画面，仅供核对。"), chat
          ? { type: "image_url", image_url: { url } }
          : { type: "input_image", image_url: url })
      } catch {
        content.push(text(id + " 的缩略图不可用，不要因此重新生成。"))
      }
    }
    shown.clear()
    if (!content.length) return
    fresh = { role: "user", content }
    messages.push(fresh)
  }

  // 图像调用后的续答保留用户文字和函数结果，已看过的附件无需反复传输。
  function replay(messages: object[]) {
    const keep = fresh
    fresh = undefined
    const off = unavailable || blocked
    if (!drew && !off) return messages
    return messages.map(message => {
      if (message === keep) return message
      if (off && "type" in message && message.type === "function_call_output" &&
          "output" in message && message.output === useBuiltin) return { ...message, output: noSearch }
      if (!drew || !("role" in message) || message.role !== "user" || !("content" in message) || !Array.isArray(message.content)) {
        return message
      }
      const content = message.content.map(part => {
        if (part.type === "input_image") return { type: "input_text", text: "［已提供图片］" }
        if (part.type === "image_url") return { type: "text", text: "［已提供图片］" }
        return part
      })
      return { ...message, content }
    })
  }

  return {
    parameters, execute, finish, source, replay, appendImages, searched, failFallback, failHosted, interruptedSearch,
    succeeded: (id: string) => successful.has(id),
    // 只供任务模式逐轮调用。限定期间撤掉本次必用的搜索，撤销后可再次声明，不改变渠道不可用的判断。
    blockSearch(value: boolean) {
      blocked = value
      if (!value) return
      pending.delete("web_search")
      fallback = undefined
    },
    /** 渠道自己画好了图。必用的画图即已完成，没有文字也算有回答。 */
    drawn() {
      hasImage = true
      pending.delete("image_generation")
    },
    get hasImage() { return hasImage },
    get tryingFallback() { return !!fallback },
    get pendingAfterSearch() { return requiredHosted && !pending.has("web_search") && (pending.size > 0 || options.task?.research === true) },
  }
}
