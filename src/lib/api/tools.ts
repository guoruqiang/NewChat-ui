import { ApiError, type ChatDelta, type ChatRequest, type ChatTool } from "@/lib/types"
import { isAbortError } from "./errors"
import { imageFunctions, imageTask, requestImage, type ImageEndpoints } from "./images"
import { parseCommands, readSearch, searchBody, sourceLink, webRun } from "./search"

export type Post = (body: object) => Promise<Response>
export type FunctionCall = { name?: string; namespace?: string; arguments?: string | null; call_id?: string }

export const maxRounds = 4
const maxCalls = 8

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

type Result = { call_id: string; output: string }

// 给用户和模型看的失败原因。带上状态码和服务端说明，方便对照渠道配置。服务端说明已在 errors.ts 里隐藏密钥。
function failure(error: unknown) {
  const status = error instanceof ApiError && error.status ? "HTTP " + error.status + " " : ""
  const message = error instanceof Error && error.message ? error.message : "未知错误"
  return (status + message).replace(/\s*\(request id: [^)]*\)/i, "").slice(0, 300)
}

// 状态只在当前提问内共享。满足一次指定的要求后，后续轮次恢复自动选择。
export function createToolRun(options: ChatRequest, postSearch?: Post, images?: ImageEndpoints) {
  const enabled = new Set(options.enabledTools ?? ["web_search", "calculate", "count_text", "image_generation"])
  const pending = new Set<ChatTool>(options.requiredTools ?? (options.tool ? [options.tool] : []))
  const chat = options.protocol === "chat"
  const seen = new Set<string>()
  const completed = new Map<string, { name: string; result: Result }>()
  const invalidTools = new Set<string>()
  let roundFunctions: Set<string> | undefined
  let searchId = options.searchId
  let unavailable = false
  // 渠道没有 /v1/alpha/search 时，改用对话接口自带的搜索工具。本机按账号记住，下次直接使用。
  let builtin = !chat && !!options.builtinSearch
  let imageUnavailable = false
  const refs = new Map((options.editableImages ?? []).map((ref, i) => ["img" + (i + 1), ref]))
  let previews = 0
  let drew = false
  let hasImage = false

  function source(value: unknown, title?: unknown) {
    const link = sourceLink(value, title)
    if (!link || seen.has(link.url)) return
    seen.add(link.url)
    return link
  }

  function available() {
    const required = pending.has("web_search") ? "web_search" : pending.has("local") ? "local" :
      pending.has("image_generation") ? "image_generation" : undefined
    const search = (!required || required === "web_search") && enabled.has("web_search") && !unavailable
    const web = search && !builtin
    const hosted = search && builtin
    const local = !required || required === "local" ? localTools.filter(t => enabled.has(t.name)) : []
    const image = (!required || required === "image_generation") && enabled.has("image_generation") && !imageUnavailable
    const functions = [...(web ? [webRun] : []), ...local, ...(image ? imageFunctions(refs) : [])]
    return { required, web, hosted, functions }
  }

  function parameters(round = 1) {
    const { required, web, hosted, functions } = available()
    // 流中收到搜索记录会改变 pending，只能影响下一轮，不能扩大本轮的执行权限。
    roundFunctions = new Set(functions.map(tool => tool.name))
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
  }

  function finish(calls: FunctionCall[] = []) {
    // 末轮正文中夹带的调用也要核对权限和编号，但不能再执行。
    if (calls.length) authorize(calls)
    if (pending.has("web_search")) throw new ApiError("server", "渠道未调用搜索工具，无法确认已联网。请换模型或关闭搜索。")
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
    const draw = imageTask(call, refs)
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
      result.output = yield* invoke(task)
      completed.set(result.call_id, { name, result })
    }
    return results
  }

  async function* invoke(task: ReturnType<typeof prepare>): AsyncGenerator<ChatDelta, string> {
    if (task.draw) {
      pending.delete("image_generation")
      drew = true
      let output = "图像生成不可用。请说明未能生成图片，继续回答，不要编造图片或链接。"
      if (!imageUnavailable) {
        yield { drawing: true }
        options.signal.throwIfAborted()
        try {
          const result = await requestImage(task.draw, options, images)
          options.signal.throwIfAborted()
          let id
          if (result.image) {
            id = "img" + (refs.size + 1)
            refs.set(id, { image: result.image, role: "assistant" })
          } else {
            id = "临时图片" + (++previews) + "（仅可预览，未保存到本机）"
          }
          hasImage = true
          output = "已生成 " + id + "。图片已展示，请用一两句话回应。"
          yield { drawing: false, ...result }
        } catch (error) {
          if (isAbortError(error) || options.signal.aborted || error instanceof ApiError && error.kind === "auth") throw error
          imageUnavailable = true
          const detail = failure(error)
          output += "原因：" + detail
          yield { drawing: false, activity: "图像生成不可用：" + detail }
        }
      }
      return output
    }
    if (!task.search) {
      pending.delete("local")
      yield { activity: task.label + " · " + task.output }
      return task.output
    }
    pending.delete("web_search")
    let output = "联网搜索不可用。请说明未能联网，依据已有信息继续回答，不要编造来源。"
    if (builtin) {
      // 同一轮里前一个调用已发现接口不可用，剩余调用由下一轮的自带搜索完成。
      output = "独立搜索接口不可用，已改用对话接口自带的搜索，请直接搜索后回答。"
    } else if (!unavailable) {
      yield { searching: task.search.keyword }
      options.signal.throwIfAborted()
      try {
        if (!postSearch) throw new ApiError("server", "未配置搜索接口。")
        searchId ??= crypto.randomUUID()
        const res = await postSearch(searchBody(options, searchId, task.search.commands))
        const data = await readSearch(res)
        options.signal.throwIfAborted()
        output = data.output
        for (const link of data.sources) {
          const ref = source(link.url, link.title)
          if (ref) yield { source: ref }
        }
      } catch (error) {
        if (isAbortError(error) || options.signal.aborted || error instanceof ApiError && error.kind === "auth") throw error
        const detail = failure(error)
        if (!chat && /does not support|not supported|\b404\b|\b405\b/i.test(detail)) {
          builtin = true
          options.onSearchMode?.("builtin")
          output = "独立搜索接口不可用，已改用对话接口自带的搜索，请直接搜索后回答。"
        } else {
          unavailable = true
          output += "原因：" + detail
          yield { searching: "", activity: "联网搜索不可用：" + detail }
          return output
        }
      }
      yield { searching: "" }
    }
    return output
  }

  // 图像调用后的续答保留用户文字和函数结果，已看过的附件无需反复传输。
  function replay(messages: object[]) {
    if (!drew) return messages
    return messages.map(message => {
      if (!("role" in message) || message.role !== "user" || !("content" in message) || !Array.isArray(message.content)) {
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

  return { parameters, execute, finish, source, replay, searched, get hasImage() { return hasImage } }
}
