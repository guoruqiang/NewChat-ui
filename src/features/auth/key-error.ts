import { serverDetail } from "@/lib/api/errors"
import { groupHint } from "@/lib/model-catalog"
import { ApiError } from "@/lib/types"

export function failureMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (!error.status && error.kind === "model") return error.message
    const detail = serverDetail(error)
    if (error.status === 401 || error.status === 403) return "API 密钥无效或没有访问权限，请检查 API 密钥和分组设置。" + detail
    if (error.kind === "rate") return "验证过于频繁，请稍后再试。" + groupHint + detail
    return "获取模型列表失败，请核对接口地址和网络。" + groupHint + detail
  }
  if (error instanceof DOMException && error.name === "TimeoutError") return "验证超时，请稍后重试。"
  return "API 密钥未保存，请检查浏览器存储权限或刷新页面后重试。"
}
