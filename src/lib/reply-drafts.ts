import { promisifyRequest } from "idb-keyval"
import { chatStore, replyDraftKey, type ReplyDraftRecord } from "./storage"

// 生成中的回答单独存放在 reply-draft 键下，由 src/runtime/reply-draft.ts 写入。
// 存档的 metadata.custom.replyDraft 为 true。运行时写会话前会经 storage.getItem 读到合并后的记录，
// 存档因此可能被写进会话。带标记的那条仍以存档为准，运行时写入最终结果后才删除存档。
// 只在本机存在存档时加载，不进首屏。
type DraftMessage = ReplyDraftRecord["message"]
type StoredRepo = { headId?: string | null; messages: { parentId: string | null; message: DraftMessage }[] }
const isDraft = (message?: DraftMessage) => message?.metadata?.custom?.replyDraft === true

function parseRepo(raw: string) {
  try {
    const repo = JSON.parse(raw) as StoredRepo
    return Array.isArray(repo?.messages) ? repo : undefined
  } catch {
    return undefined
  }
}

// 会话里还没有这条回答，或只有较早合并进去的存档时，换成最新的存档。运行时写入的最终结果优先。
export function withReplyDraft(raw: string | undefined, draft: ReplyDraftRecord | undefined) {
  if (!raw || !draft) return raw
  const repo = parseRepo(raw)
  if (!repo || !repo.messages.some(item => item.message?.id === draft.parentId)) return raw
  const index = repo.messages.findIndex(item => item.message?.id === draft.message.id)
  if (index >= 0 && !isDraft(repo.messages[index].message)) return raw
  const entry = { parentId: draft.parentId, message: draft.message }
  if (index >= 0) repo.messages[index] = entry
  else {
    repo.messages.push(entry)
    if (repo.headId === draft.parentId) repo.headId = draft.message.id
  }
  return JSON.stringify(repo)
}

// 会话已写入同一编号的最终结果后删除存档。删除前在同一事务里核对编号，不误删下一条回答的存档。
export async function settleReplyDraft(account: string, thread: string, value: string, draft: ReplyDraftRecord) {
  const saved = parseRepo(value)?.messages.find(item => item.message?.id === draft.message.id)
  if (!saved || isDraft(saved.message)) return
  const key = replyDraftKey(account, thread)
  await chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    const current = await promisifyRequest<ReplyDraftRecord | undefined>(store.get(key))
    if (current?.message.id === draft.message.id) store.delete(key)
    return done
  })
}
