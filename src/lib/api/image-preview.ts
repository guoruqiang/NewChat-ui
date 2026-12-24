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

type Frame = { serial: number; image: string }
const partials = new WeakMap<Session, Map<string, Frame[]>>()
const listeners = new Set<() => void>()
let serial = 0
export function subscribePreviews(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function imagePreviews(session: Session | null, message: string) {
  return session && partials.get(session)?.get(message)
}

// 每次请求占一格，后到的中间帧只替换自己。此对象不进入消息、任务或历史。
export function previewSlot(session: Session | null, message?: string) {
  if (!session || !message) return
  const id = ++serial
  const byMessage = partials.get(session) ?? new Map<string, Frame[]>()
  partials.set(session, byMessage)
  return (image?: string) => {
    const frames = byMessage.get(message) ?? []
    const next = frames.filter(frame => frame.serial !== id)
    if (image) next.push({ serial: id, image })
    else if (next.length === frames.length) return
    if (next.length) byMessage.set(message, next.sort((a, b) => a.serial - b.serial))
    else byMessage.delete(message)
    listeners.forEach(fn => fn())
  }
}
