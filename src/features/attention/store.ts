import { useSyncExternalStore } from "react"
import { useAuiState, type ThreadMessage } from "@assistant-ui/react"
import type { TaskState } from "@/runtime/tasks/state"
import { getAccountId } from "@/lib/api/session"
import { preference, savePreference } from "@/lib/chat-options"
import { historyErrors, prefixFor, storage } from "@/lib/storage"

type Result = "failed" | "done"
export type Attention = "running" | "input" | Result
type Entry = { threadId: string; state: Attention; unread: boolean }
const events = new EventTarget()
const subscribe = (listener: () => void) => {
  events.addEventListener("change", listener)
  return () => events.removeEventListener("change", listener)
}

let owner = ""
let visible = ""
let notificationFailed = false
const entries = new Map<string, Entry>()
const empty: Entry[] = []
let list: Entry[] = empty

function publish() {
  list = [...entries.values()]
  events.dispatchEvent(new Event("change"))
}

// 每次只修改对应编号，保留其他标签页刚写入的结果。
function readUnread() {
  const key = prefixFor(owner) + "unread"
  const raw = preference(key)
  const saved = new Map<string, Result>()
  if (!raw) return saved
  let data: unknown
  try { data = JSON.parse(raw) } catch { savePreference(key, "") }
  if (Array.isArray(data)) {
    for (const id of data) if (typeof id === "string" && id) saved.set(id, "done")
  } else if (data && typeof data === "object") {
    for (const [id, state] of Object.entries(data)) {
      if (id && (state === "done" || state === "failed")) saved.set(id, state)
    }
  }
  return saved
}

// 未读对应哪一条回答。单独存放，旧版仍能读懂原来的键。
function readAnswers(): Record<string, unknown> {
  try { return Object(JSON.parse(preference(prefixFor(owner) + "unread-answers") || "{}")) } catch { return {} }
}

function saveUnread(saved: Map<string, Result>, added?: Record<string, string>) {
  const answers = Object.entries({ ...readAnswers(), ...added }).filter(([id]) => saved.has(id))
  savePreference(prefixFor(owner) + "unread-answers", answers.length ? JSON.stringify(Object.fromEntries(answers)) : "")
  savePreference(prefixFor(owner) + "unread", saved.size ? JSON.stringify(Object.fromEntries(saved)) : "")
}

export function startAttention(account: string) {
  owner = account
  visible = ""
  notificationFailed = false
  entries.clear()
  for (const [threadId, state] of readUnread()) entries.set(threadId, { threadId, state, unread: true })
  publish()
  const sync = (event: StorageEvent) => {
    if (event.key !== prefixFor(account) + "unread") return
    const saved = readUnread()
    for (const entry of entries.values()) if (entry.unread && !saved.has(entry.threadId)) {
      if (entry.state === "done") entries.delete(entry.threadId)
      else entries.set(entry.threadId, { ...entry, unread: false })
    }
    for (const [threadId, result] of saved) {
      const state = entries.get(threadId)?.state
      entries.set(threadId, { threadId, state: state === "running" || state === "input" ? state : result, unread: true })
    }
    publish()
  }
  window.addEventListener("storage", sync)
  return () => {
    window.removeEventListener("storage", sync)
    owner = visible = ""
    entries.clear()
    publish()
  }
}

export function markRead(account: string, threadId?: string) {
  if (account !== owner) return
  const saved = readUnread()
  if (threadId && !entries.get(threadId)?.unread) {
    if (saved.delete(threadId)) saveUnread(saved)
    return
  }
  for (const entry of entries.values()) {
    if (threadId && entry.threadId !== threadId || !entry.unread) continue
    saved.delete(entry.threadId)
    if (entry.state === "done") entries.delete(entry.threadId)
    else entries.set(entry.threadId, { ...entry, unread: false })
  }
  saveUnread(saved)
  publish()
}

export function forgetThread(account: string, threadId: string) {
  if (account !== owner) return
  const saved = readUnread()
  if (saved.delete(threadId)) saveUnread(saved)
  entries.delete(threadId)
  publish()
}

export function viewThread(threadId: string, message?: ThreadMessage) {
  visible = threadId
  if (!threadId) return
  const account = owner
  const entry = entries.get(threadId)
  if (!message || !entry?.unread || entry.state === "running" || entry.state === "input") return markRead(account, threadId)
  // 执行页的回答可能没能写入本机。此时存储和本页都是旧内容，只能靠编号和结果判断用户有没有看到。
  const answer = readAnswers()[threadId]
  const shown = message.content.find(part => part.type === "data" && part.name === "task")
  if (answer && (answer !== message.id || entry.state === "done" && shown?.type === "data" && (shown.data as TaskState).phase !== "completed")) return
  // 同一个对话可能在另一标签页追加了回答，旧快照不能替用户读掉这条提醒。
  void storage.getItem(prefixFor(account) + "messages:" + threadId).then(raw => {
    if (!raw || visible !== threadId || entries.get(threadId) !== entry) return
    const saved = JSON.parse(raw)
    if (saved.headId !== message.id) return
    // 中间检查点和最终断流结果可能同为 interrupted，只核对当前任务和可见正文。
    const task = message.content.find(part => part.type === "data" && part.name === "task")
    if (task?.type === "data") {
      const current = saved.messages.find((row: { message: ThreadMessage }) => row.message.id === message.id)?.message as ThreadMessage | undefined
      const result = current?.content.find(part => part.type === "data" && part.name === "task")
      if (!current || result?.type !== "data") return
      const shown = task.data as TaskState
      const latest = result.data as TaskState
      if (latest.phase !== shown.phase || latest.ended !== shown.ended || latest.requests !== shown.requests ||
          current.content.find(p => p.type === "text")?.text !== message.content.find(p => p.type === "text")?.text) return
    }
    markRead(account, threadId)
  }).catch(() => historyErrors.dispatchEvent(new Event("error")))
}

export function report(account: string, threadId: string, state?: Attention, answer?: string) {
  if (account !== owner) return
  const previous = entries.get(threadId)
  if (state === previous?.state) return
  if (state === "done" || state === "failed") {
    const unread = threadId !== visible
    if (unread) {
      const saved = readUnread()
      saved.set(threadId, state)
      // 失败时回答可能不进入历史，仍按原来的方式核对。
      saveUnread(saved, answer && state === "done" ? { [threadId]: answer } : undefined)
    }
    if (state === "done" && !unread) entries.delete(threadId)
    else entries.set(threadId, { threadId, state, unread })
  } else if (state) {
    entries.set(threadId, { threadId, state, unread: !!previous?.unread })
  } else {
    // 排队的下一问取消后，上一问的未读结果仍可打开。
    const result = previous?.unread && readUnread().get(threadId)
    if (result) entries.set(threadId, { threadId, state: result, unread: true })
    else entries.delete(threadId)
  }
  publish()
  if (state && state !== "running" && document.visibilityState === "hidden") {
    events.dispatchEvent(new CustomEvent("notify", { detail: { threadId, state } }))
  }
}

export function onNotification(show: (item: Pick<Entry, "threadId" | "state">) => void) {
  const notify = (event: Event) => show((event as CustomEvent).detail)
  events.addEventListener("notify", notify)
  return () => events.removeEventListener("notify", notify)
}

export function setNotificationFailed(value: boolean) {
  notificationFailed = value
  events.dispatchEvent(new Event("change"))
}

export function useNotificationFailed() {
  return useSyncExternalStore(subscribe, () => notificationFailed)
}

export function useAttention(threadId?: string) {
  return useSyncExternalStore(subscribe, () => threadId && owner === getAccountId() ? entries.get(threadId) : undefined)
}

export function useAttentionList() {
  return useSyncExternalStore(subscribe, () => owner === getAccountId() ? list : empty)
}

// 只计入可以从列表打开的会话。未读和待答按同一会话计一次。
export function useInbox() {
  const list = useAttentionList()
  const items = useAuiState(s => s.threads.threadItems)
  const rows = list.flatMap(entry => {
    const item = items.find(i => i.remoteId === entry.threadId && !i.custom?.locked)
    return item ? [{ ...entry, title: item.title, id: item.id }] : []
  })
  return { list, rows, count: rows.filter(e => e.unread || e.state === "input").length }
}
