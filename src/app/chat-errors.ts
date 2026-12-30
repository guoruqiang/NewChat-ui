import { isAssistantError } from "@assistant-ui/core"
import type { ChatModelAdapter, ChatModelRunResult, ThreadMessage } from "@assistant-ui/react"
import { ApiError, VisionRequiredError, type ApiErrorKind } from "@/lib/types"
import { LostReply, redactApiKey, ReportedNetworkError, serverDetail } from "@/lib/api/errors"
import { requiredTools } from "@/lib/chat-options"

export const errorHints = {
  auth: "登录已失效，请重新登录。",
  quota: "余额不足，请充值后再试。",
  model: "当前模型不可用，请切换模型后再试。",
  rate: "请求太频繁，请稍后再试。",
  network: "网络连接中断，请检查网络后重试。",
  server: "暂时无法生成回复，请稍后重试。",
  context: "请求内容过长，超出了模型的上下文或服务的请求大小限制。",
} satisfies Record<ApiErrorKind, string>

export function userText(messages: readonly ThreadMessage[]) {
  const question = messages.findLast((message) => message.role === "user")
  if (question?.metadata.custom.partialRevision === true) return ""
  return question?.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? ""
}

export function asMessageError(error: unknown) {
  if (error instanceof ApiError) {
    const { kind, status, serverMessage } = error
    const detail = redactApiKey(error.message).trim()
    const hint = kind === "server" || error instanceof LostReply || error instanceof VisionRequiredError
      ? detail !== serverMessage ? detail : ""
      : errorHints[kind]
    const upstream = serverDetail(error)
    const message = error instanceof ReportedNetworkError ? "回复未完成，请重试。" :
      upstream && !hint.includes(upstream) ? hint + upstream : hint
    return { code: kind, message: message || errorHints[kind], ...(status ? { statusCode: status } : {}) }
  }
  // 各浏览器对按需模块加载失败的说明不同。
  if (error instanceof Error && /dynamically imported module|importing a module script/i.test(error.message))
    return { code: "network" as const, message: "部分网页文件没有加载成功，网站可能已更新。请刷新网页后重试。" }
  const kind = error instanceof TypeError ? "network" : "server"
  return { code: kind, message: errorHints[kind] }
}

// 默认异常转换只保留 message。用 assistant-ui 的结构化状态传递分类并保留已流出的内容。
export function withChatErrors(
  adapter: ChatModelAdapter,
  onExpired: () => void,
): ChatModelAdapter {
  return {
    async *run(options) {
      function format(result: ChatModelRunResult): ChatModelRunResult {
        const status = result.status
        if (status?.type !== "incomplete" || status.reason !== "error" || !isAssistantError(status.error))
          return result
        const { code, message, statusCode } = status.error
        if (!Object.hasOwn(errorHints, code)) return result
        const error = asMessageError(new ApiError(code as ApiErrorKind, message, statusCode, statusCode ? message : undefined))
        if (error.code === "auth") onExpired()
        return { ...result, status: { ...status, error: { ...status.error, ...error } } }
      }
      try {
        const result = adapter.run(options)
        if (Symbol.asyncIterator in result) {
          for await (const chunk of result) yield format(chunk)
        } else yield format(await result)
      } catch (error) {
        if (options.abortSignal.aborted || (error instanceof Error && error.name === "AbortError")) {
          yield { status: { type: "incomplete", reason: "cancelled" } }
          return
        }
        const failure = asMessageError(error)
        if (failure.code === "auth") onExpired()
        // 原提问的必用工具已从输入框清空。重试只读取这条消息记录的选择。
        yield {
          status: { type: "incomplete", reason: "error", error: failure },
          metadata: { custom: { requiredTools: requiredTools(options.runConfig.custom),
            mode: options.runConfig.custom?.mode ?? "chat", preset: options.runConfig.custom?.preset,
            imageModel: options.runConfig.custom?.imageModel, imageOptions: options.runConfig.custom?.imageOptions,
            imageTarget: options.runConfig.custom?.imageTarget, effort: options.runConfig.custom?.effort } },
        }
      }
    },
  }
}
