import { ApiError, type ChatDelta, type ChatRequest, type ChatTool } from "@/lib/types"
import { isAbortError } from "./errors"
import { imageFunctions, imageTask, requestImage, type ImageEndpoints } from "./images"
import { parseCommands, readSearch, searchBody, sourceLink, webRun } from "./search"

export type Post = (body: object) => Promise<Response>
export type FunctionCall = { name?: string; namespace?: string; arguments?: string; call_id?: string }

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
  const invalid = new ApiError("server", "模型请求了未启用的工具或参数无效，已停止。")
  let args
  try {
    args = JSON.parse(item.arguments ?? "")
  } catch { throw invalid }
  if (item.name === "count_text" && typeof args?.text === "string") {
    return `共 ${[...args.text].length} 个字符，去除空白后 ${[...args.text.replace(/\s/g, "")].length} 个字符`
  }
  if (item.name !== "calculate" || !Number.isFinite(args?.a) || !Number.isFinite(args?.b)) throw invalid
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
  if (!isWebRun(call)) return call
  const { namespace: _namespace, ...rest } = call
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
    return { required, web, hosted, local, image }
  }

  function parameters() {
    const { required, web, hosted, local, image } = available()
    const tools: object[] = hosted ? [{ type: "web_search" }] : []
    for (const tool of [...(web ? [webRun] : []), ...local, ...(image ? imageFunctions(refs) : [])]) {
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

  function finish() {
    if (pending.has("web_search")) throw new ApiError("server", "渠道未调用搜索工具，无法确认已联网。请换模型或关闭搜索。")
    if (pending.has("local")) throw new ApiError("server", "模型未调用指定的本机工具，请换模型或关闭工具。")
    if (pending.has("image_generation")) throw new ApiError("server", "渠道未返回图像，请换模型或关闭图像生成。")
  }

  async function* execute(calls: FunctionCall[], round: number): AsyncGenerator<ChatDelta, Result[]> {
    if (round >= 4) throw new ApiError("server", "本次提问已达到四轮对话请求上限，已停止调用工具。")
    if (calls.length > 8) throw new ApiError("server", "每轮最多调用八次工具，已停止本轮调用。")
    const ids = new Set<string>()
    const { web, local, image } = available()
    // 整批校验通过后再执行，避免半途发现未授权的函数或缺失的调用编号。
    const tasks = calls.map(call => {
      const id = call.call_id
      if (typeof id !== "string" || !id.trim() || ids.has(id)) throw new ApiError("server", "工具调用编号缺失或重复。")
      ids.add(id)
      if (web && isWebRun(call)) return { id, search: searchArguments(call.arguments) }
      const draw = image && imageTask(call, refs)
      if (draw) return { id, draw }
      if (!call.namespace && local.some(t => t.name === call.name)) {
        return { id, label: call.name === "calculate" ? "计算器" : "字数统计", output: localOutput(call) }
      }
      throw new ApiError("server", "模型请求了未启用的工具，已停止。")
    })
    const results: Result[] = []
    for (const task of tasks) {
      options.signal.throwIfAborted()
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
        results.push({ call_id: task.id, output })
        continue
      }
      if (!task.search) {
        pending.delete("local")
        yield { activity: task.label + " · " + task.output }
        results.push({ call_id: task.id, output: task.output })
        continue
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
            results.push({ call_id: task.id, output })
            continue
          }
        }
        yield { searching: "" }
      }
      results.push({ call_id: task.id, output })
    }
    return results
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
