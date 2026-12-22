import { promisifyRequest } from "idb-keyval"
import type { QuoteInfo, ThreadMessage } from "@assistant-ui/react"
import { visibleText } from "@/components/assistant-ui/elements/citations"
import { expireSession } from "@/features/auth/auth-store"
import { serverDetail } from "@/lib/api/errors"
import { getSession } from "@/lib/api/session"
import { featureEnabled } from "@/lib/chat-options"
import { chatStore, memoryChanges, onHistoryRemoval, prefixFor } from "@/lib/storage"
import { ApiError, type Session } from "@/lib/types"
import { quotedText } from "@/runtime/context"
import { requestText, type TextRequest } from "@/runtime/model-adapter"
import { redactCredentials } from "@/runtime/tasks/redact"
import type { TaskState } from "@/runtime/tasks/state"
import { localLabel } from "@/i18n"
import { parseMemories, readMemories, validText, type Memory } from "@/lib/memories"

// 运行时和界面会包装成不同的消息对象，但共享同一份 metadata。导入的同名消息没有这份引用。
export const notices = new WeakMap<ThreadMessage["metadata"], string>()
export const noticeChanges = new EventTarget()

export async function changeMemories(session: Session, update: (list: Memory[]) => Memory[]) {
  const key = prefixFor(session.accountId) + "memories"
  await chatStore("readwrite", async store => {
    const current = parseMemories(await promisifyRequest(store.get(key)), session.apiKey)
    if (session !== getSession()) return
    const next = update(current)
    if (next === current) return
    store.put(next, key)
    await promisifyRequest(store.transaction)
    const removed = current.filter(item => !next.includes(item)).map(item => item.text.trim())
    memoryChanges.dispatchEvent(new CustomEvent(session.accountId, { detail: removed }))
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(key)
      channel.postMessage(removed)
      channel.close()
    }
  })
}

export async function extract(run: TextRequest & { threadId: string }, messages: readonly ThreadMessage[],
  signal: AbortSignal, locked: () => boolean) {
  const { session, threadId } = run
  const last = messages.at(-1)
  const user = messages.findLast(m => m.role === "user")
  if (last?.role !== "assistant" || last.status.type !== "complete" || !user || user.metadata.custom.partialRevision ||
      last.content.some(p => p.type === "data" && p.name === "task" && (p.data as TaskState).phase !== "completed")) return
  let removed = false
  const stop = onHistoryRemoval(session.accountId, threadId, () => { removed = true })
  // 并行提取时，新存入的记忆也可能在本轮返回前已被用户删除或编辑。
  const excluded = new Set<string>()
  const exclude = (event: Event) => {
    if (event instanceof CustomEvent) for (const text of event.detail) excluded.add(text)
  }
  memoryChanges.addEventListener(session.accountId, exclude)
  // 与其他页面只在本次提取期间共享已移除的脱敏文本，不另存一份记忆。
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(prefixFor(session.accountId) + "memories")
  if (channel) channel.onmessage = event => {
    for (const text of event.data) excluded.add(text)
  }
  const allowed = () => !removed && !signal.aborted && getSession() === session && featureEnabled("memory") && !locked()
  try {
    if (!allowed()) return
    const previous = await readMemories(session.accountId)
    if (!allowed()) return
    const question = quotedText(user.content.filter(p => p.type === "text").map(p => p.text).join("\n"),
      user.metadata.custom.quote as QuoteInfo | undefined)
    const answer = visibleText(last.content.filter(p => p.type === "text").map(p => p.text).join("\n"))
    const prompt = "只提取用户明确表达、以后仍有用的偏好或事实，输出 JSON 数组，没有就输出 []。每条不超过 200 字。\n" +
      JSON.stringify({ question, answer, memories: previous.filter(m => !m.review).map(m => m.text) })
    const result = await requestText(run, redactCredentials(prompt, session.apiKey), "无法更新记忆。", signal)
    if (!allowed()) return
    const values: unknown = JSON.parse(result)
    if (!Array.isArray(values) || !values.every(validText)) throw new Error("memories")
    const added = new Set(values.map(value => redactCredentials(value.trim(), session.apiKey)))
    for (const text of added) if (!validText(text)) throw new Error("memories")
    for (const item of previous) excluded.add(item.text.trim())
    let changed = false
    if (added.size) await changeMemories(session, list => {
      if (!allowed()) return list
      for (const text of excluded) added.delete(text)
      for (const item of list) added.delete(item.text.trim())
      if (!added.size) return list
      changed = true
      return [...list, ...[...added].map(text => ({
        id: crypto.randomUUID(), created: Date.now(), source: threadId, text,
      }))].slice(-100)
    })
    if (!changed || !allowed()) return
    notices.set(last.metadata, "ok")
  } catch (error) {
    if (!allowed()) return
    if (error instanceof ApiError && error.status === 401) return expireSession(session, undefined, error)
    notices.set(last.metadata, error instanceof ApiError ? redactCredentials(serverDetail(error) || localLabel(error.message), session.apiKey) : "")
  } finally {
    stop()
    channel?.close()
    memoryChanges.removeEventListener(session.accountId, exclude)
  }
  noticeChanges.dispatchEvent(new Event(last.id))
}
