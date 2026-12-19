import type { Session } from "@/lib/types"

// 签名地址只存在于当前登录会话。历史和备份中只保存提示文字。
export const previewNotice = "图片未保存到本机"
const previews = new WeakMap<Session, Map<string, string[]>>()

function key(thread: string | undefined, message: string) {
  return JSON.stringify([thread, message])
}

export function rememberPreview(session: Session, thread: string | undefined, message: string, url: string) {
  const byMessage = previews.get(session) ?? new Map<string, string[]>()
  const id = key(thread, message)
  byMessage.set(id, [...(byMessage.get(id) ?? []), url])
  previews.set(session, byMessage)
}

export function previewUrls(session: Session | null, thread: string | undefined, message: string) {
  return session ? previews.get(session)?.get(key(thread, message)) : undefined
}
