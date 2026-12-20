import type { FileLimit } from "@/i18n/files"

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
