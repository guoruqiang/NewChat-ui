import { isAssistantError } from "@assistant-ui/core"
import type { ChatModelAdapter, ChatModelRunResult, ThreadMessage } from "@assistant-ui/react"
import { ApiError, type ApiErrorKind } from "@/lib/types"

export const errorHints = {
  auth: "登录已失效，请重新登录。",
  quota: "余额不足，请充值后再试。",
  model: "当前模型不可用，请切换模型后再试。",
  rate: "请求太频繁，请稍后再试。",
  network: "网络连接中断，请检查网络后重试。",
  server: "暂时无法生成回复，请稍后重试。",
} satisfies Record<ApiErrorKind, string>

export function userText(messages: readonly ThreadMessage[]) {
  const question = messages.findLast((message) => message.role === "user")
  return question?.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? ""
}

function asMessageError(error: unknown) {
  if (error instanceof ApiError) {
    const { kind } = error
    const detail = error.message.replace(/sk-[\x21-\x7e]+/gi, "［已隐藏］").trim()
    if (kind === "model" && detail.includes("图片")) return { code: kind, message: detail }
    return { code: kind, message: kind === "server" && detail ? detail : errorHints[kind] }
  }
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
        const error = asMessageError(new ApiError(code as ApiErrorKind, message, statusCode))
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
        yield { status: { type: "incomplete", reason: "error", error: failure } }
      }
    },
  }
}
