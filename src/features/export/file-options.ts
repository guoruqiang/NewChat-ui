import type { FileLimit } from "@/i18n/files"
import { redactCredentials } from "@/runtime/tasks/redact"

export const originalCredential = "原件包含当前密钥，已取消备份。请取消勾选「包含原始文件」后重试。"

export const otherCredential = "原件名称或内容含有凭据，已取消备份。请取消勾选「包含原始文件」后重试。"

export async function originalIssue(name: string, file: Blob, key?: string) {
  const bytes = await file.arrayBuffer()
  let text, binary
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    binary = text.includes("\0")
  } catch {
    // 无效 UTF-8 仍查找当前密钥。合法文本本身也可以含有 U+FFFD。
    text = new TextDecoder().decode(bytes)
    binary = true
  }
  if (key && [name, text].some(value => value.includes(key) || value.includes(encodeURIComponent(key)))) return originalCredential
  // 原件按摘要校验，不能静默改字节。二进制数据只匹配确切的当前密钥。
  const plain = file.type.startsWith("text/") || !binary
  if (name !== redactCredentials(name) || plain && text !== redactCredentials(text)) return otherCredential
}

// 仅在当前账号的「数据」面板打开期间有效。导出模块在点击按钮时才加载。
type FileOptions = { include: boolean; report(message: string | { limit: FileLimit }): void }
const options = new Map<string, FileOptions>()

export function registerFileOptions(account: string, value: FileOptions) {
  options.set(account, value)
  return () => { options.delete(account) }
}

export function fileOptions(account: string) {
  return options.get(account)
}
