import { useSyncExternalStore } from "react"
import type { ThreadAssistantMessagePart } from "@assistant-ui/react"

// 取回工作在账号层进行，按需加载。这里只保存界面要显示的状态，两边都从这里读写。
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(fn => fn())
export function subscribeCollecting(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

const active = new Map<string, number>()
export function showCollection(id: string) {
  active.set(id, (active.get(id) ?? 0) + 1)
  notify()
  return () => {
    const left = (active.get(id) ?? 1) - 1
    if (left) active.set(id, left)
    else active.delete(id)
    notify()
  }
}

export function useCollecting(id: string) {
  return useSyncExternalStore(subscribeCollecting, () => active.has(id))
}

/** 正在取回的一轮回答。 */
export type Collected = {
  threadId: string; parentId: string; messageId: string; created: number
  /** 普通聊天已取到的完整内容。 */
  parts?: readonly ThreadAssistantMessagePart[]
  /** 工作模式本轮已取到的正文，其余内容以检查点为准。 */
  text?: string
  stop(): void
}
// 键为待取记录的编号。工作模式的一条回答可能同时有主任务和多个子任务。
const replies = new Map<string, Collected>()
export function showReply(id: string, value: Collected) {
  replies.set(id, value)
  notify()
  return () => {
    if (replies.delete(id)) notify()
  }
}
export function collectedIn(threadId: string) {
  const list = [...replies.values()].filter(item => item.threadId === threadId)
  return list.find(item => item.parts || item.text) ?? list[0]
}
export const isCollecting = (messageId?: string) => [...replies.values()].some(item => item.messageId === messageId)
export function useReplyCollecting(messageId?: string) {
  return useSyncExternalStore(subscribeCollecting, () => isCollecting(messageId))
}
export function stopCollecting(messageId?: string) {
  for (const item of [...replies.values()]) if (item.messageId === messageId) item.stop()
}

/** 已挂载的会话。取回时据此决定先后，并避开本页正在生成的回答。 */
export type Viewer = { threadId(): string | undefined; main(): boolean; live(): boolean }
export const viewers = new Set<Viewer>()
// scan 表示可能有新的内容可取，merged 表示一条回答已写进历史。
export type Merged = Pick<Collected, "threadId" | "parentId" | "messageId">
export const recoveryEvents = new EventTarget()
export const requestScan = () => recoveryEvents.dispatchEvent(new Event("scan"))
export const announceMerge = (detail: Merged) => recoveryEvents.dispatchEvent(new CustomEvent("merged", { detail }))

// 后端已接收的回答，关闭网页也会继续生成。很快就有正文时不必提示。
const accepted = new Set<string>()
export function showAccepted(messageId: string, delay = 3000) {
  const timer = setTimeout(() => { accepted.add(messageId); notify() }, delay)
  return () => {
    clearTimeout(timer)
    if (accepted.delete(messageId)) notify()
  }
}
export function useAccepted(messageId: string) {
  return useSyncExternalStore(subscribeCollecting, () => accepted.has(messageId))
}
