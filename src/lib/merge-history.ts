import type { ThreadAssistantMessage, ThreadMessage } from "@assistant-ui/react"
import { promisifyRequest } from "idb-keyval"
import { chatStore, messageChanges, prefixFor, replyDraftKey, type ReplyDraftRecord } from "./storage"

export type Repo = { headId?: string | null; messages: { parentId: string | null; message: ThreadMessage }[] }
type Target = { threadId: string; parentId: string; messageId: string }
type Context = { store: IDBObjectStore; repo: Repo }
/** 返回新的消息。undefined 表示消息不变，只提交其他改动。false 表示全部放弃。 */
type Change = (message: ThreadAssistantMessage | undefined, context: Context) => Promise<ThreadAssistantMessage | undefined | false>

export const isDraft = (message?: { metadata?: { custom?: Record<string, unknown> } }) => message?.metadata?.custom?.replyDraft === true

// 取回的图片和文字共用。在一个事务里读会话和存档，只修改与原问题相连的那条回答。
// 其他分支和当前位置保持不变，用户切换分支后不会被抢回。
export async function mergeMessage(account: string, target: Target, change: Change) {
  const key = prefixFor(account) + "messages:" + target.threadId
  const draftKey = replyDraftKey(account, target.threadId)
  const saved = await chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    try {
      const raw = await promisifyRequest<string | undefined>(store.get(key))
      const draft = await promisifyRequest<ReplyDraftRecord | undefined>(store.get(draftKey))
      if (!raw) return false
      const repo: Repo = JSON.parse(raw)
      const parent = repo.messages.find(item => item.message.id === target.parentId)
      const entry = repo.messages.find(item => item.message.id === target.messageId)
      if (parent?.message.role !== "user") return false
      if (entry && (entry.parentId !== target.parentId || entry.message.role !== "assistant")) return false
      // 存档只在会话里还没有这条回答，或只有较早合并进去的存档时有效。
      const own = draft?.message.id === target.messageId ? draft : undefined
      const current = own && (!entry || isDraft(entry.message)) ? own.message as unknown as ThreadAssistantMessage
        : entry?.message as ThreadAssistantMessage | undefined
      const message = await change(current, { store, repo })
      if (message === false) return false
      if (message) {
        if (entry) entry.message = message
        else repo.messages.push({ parentId: target.parentId, message })
        if (repo.headId === target.parentId) repo.headId = target.messageId
        store.put(JSON.stringify(repo), key)
        if (own && isDraft(message)) store.put({ ...own, message }, draftKey)
        else if (own) store.delete(draftKey)
      }
      await done
      return true
    } catch (error) {
      // put 同步抛错时 IndexedDB 不会自动撤销前面已经排队的写入。
      try { store.transaction.abort() } catch { /* 异步错误可能已中止事务 */ }
      await done.catch(() => {})
      throw error
    }
  })
  if (saved) messageChanges.dispatchEvent(new CustomEvent(account, { detail: target.threadId }))
  return saved
}
