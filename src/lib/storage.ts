import {
  createLocalStorageAdapter,
  createSimpleTitleAdapter,
  type AsyncStorageLike,
} from "@assistant-ui/core/react"
import { createStore, del, get, getMany, promisifyRequest, set } from "idb-keyval"
import { quotedText } from "@/runtime/quoted-text"

export const memoryChanges = new EventTarget()
export const messageChanges = new EventTarget()
/** 网盘同步写入了本机记录。detail 是内容变过或被删除的对话，已打开的页面据此刷新。 */
export const syncWrites = new EventTarget()
export const historyErrors = new EventTarget()
/** 回答已生成，但没能写进本机。后端还留着，腾出空间后可以重试。 */
export const unsaved = () => historyErrors.dispatchEvent(new CustomEvent("error", { detail: "unsaved" }))
const removals = new EventTarget()

export function onHistoryRemoval(account: string, thread: string | undefined, cancel: () => void) {
  const key = prefixFor(account)
  removals.addEventListener(key, cancel)
  if (thread) removals.addEventListener(key + "messages:" + thread, cancel)
  return () => {
    removals.removeEventListener(key, cancel)
    if (thread) removals.removeEventListener(key + "messages:" + thread, cancel)
  }
}

// 请浏览器不要在空间不足时自动清理本机记录。浏览器可能先拒绝、以后再同意，所以每次打开页面都申请一次。
let requested = false
export async function requestPersistence() {
  if (requested) return
  requested = true
  try { await navigator.storage?.persist?.() } catch { /* 拒绝持久化时继续使用普通存储。 */ }
}

async function write(key: string, value?: string) {
  const match = /^new-api-chat:([^:]+):messages:(.+)$/.exec(key)
  try {
    if (match && value === undefined) {
      // 先停止生成中的存档，再删除会话和未合并的存档，避免删除后又被写回。
      removals.dispatchEvent(new Event(key))
      await del(replyDraftKey(match[1], match[2]), chatStore)
      await removeJobs(match[1], match[2])
    }
    if (match && (value === undefined || value.includes('"fileId":') || value.includes('"scanPages":'))) {
      const { writeMessages } = await import("./files")
      await writeMessages(match[1], match[2], value)
    } else if (value === undefined) await del(key, chatStore)
    else await set(key, value, chatStore)
    if (match) messageChanges.dispatchEvent(new CustomEvent(match[1], { detail: match[2] }))
  } catch (error) {
    historyErrors.dispatchEvent(new Event("error"))
    throw error
  }
  if (!match || value === undefined) return
  void requestPersistence()
  // 清理失败只会留下一份被会话覆盖的旧存档，不影响本次写入。
  await settleReplyDraft(match[1], match[2], value).catch(() => {})
  if (value.includes('"job":')) await (await import("./image-jobs")).settleImages(match[1], match[2], value).catch(() => {})
  if (settledReplies.size) await settleReplies(value).catch(() => {})
}

// 已完整读完的回答，键为消息编号。最终内容写进历史后逐个调用，删除待取记录和后端的副本。
export const settledReplies = new Map<string, (() => Promise<void>)[]>()
async function settleReplies(value: string) {
  const { messages }: { messages: { message: ReplyDraftRecord["message"] }[] } = JSON.parse(value)
  for (const { message } of messages) {
    const list = settledReplies.get(message.id)
    if (!list || message.metadata?.custom?.replyDraft) continue
    settledReplies.delete(message.id)
    await Promise.all(list.map(forget => forget()))
  }
}

async function removeJobs(account: string, thread?: string) {
  const [images, replies] = await Promise.all([import("./image-jobs"), import("./reply-jobs")])
  await Promise.all([images.removeImageJobs(account, thread), replies.removeReplies(account, thread)])
}

export const storage: AsyncStorageLike = {
  async getItem(key) {
    const match = /^new-api-chat:([^:]+):messages:(.+)$/.exec(key)
    const [stored, draft] = match
      ? await getMany<string | ReplyDraftRecord>([key, replyDraftKey(match[1], match[2])], chatStore)
      : [await get<string>(key, chatStore)]
    let raw = stored as string | undefined
    if (raw && draft) raw = (await import("./reply-drafts")).withReplyDraft(raw, draft as ReplyDraftRecord)
    if (!raw?.includes('"scanPages":') || !match) return raw ?? null
    const { loadScans } = await import("@/features/attachments/scans")
    return loadScans(match[1], match[2], raw)
  },
  setItem: write,
  removeItem: write,
}

// 生成中的回答单独存放，合并和清理见 reply-drafts.ts。写入时不读取会话记录，切到后台时能在页面冻结前完成。
export type ReplyDraftRecord = { parentId: string; message: { id: string; metadata?: { custom?: Record<string, unknown> }; [field: string]: unknown } }
export const replyDraftKey = (account: string, thread: string) => prefixFor(account) + "reply-draft:" + thread

// 运行时写入同一编号的最终结果后删除存档。没有存档时不加载合并模块。
async function settleReplyDraft(account: string, thread: string, value: string) {
  const draft = await get<ReplyDraftRecord>(replyDraftKey(account, thread), chatStore)
  if (draft) await (await import("./reply-drafts")).settleReplyDraft(account, thread, value, draft)
}

// 直接读取会话记录的地方用这个函数，与运行时看到的内容一致。
export async function readMessages(account: string, threads: readonly string[]) {
  const keys = threads.flatMap(thread => [prefixFor(account) + "messages:" + thread, replyDraftKey(account, thread)])
  const values = await getMany<string | ReplyDraftRecord | undefined>(keys, chatStore)
  const records = threads.map((_, index) => values[index * 2] as string | undefined)
  const drafts = threads.map((_, index) => values[index * 2 + 1] as ReplyDraftRecord | undefined)
  if (!drafts.some(Boolean)) return records
  const { withReplyDraft } = await import("./reply-drafts")
  return records.map((raw, index) => withReplyDraft(raw, drafts[index]))
}

// 单个请求，不读取，写完立即提交。页面隐藏时浏览器只给很短的时间。
export function saveReplyDraft(account: string, thread: string, draft: ReplyDraftRecord) {
  return chatStore("readwrite", store => {
    store.put(draft, replyDraftKey(account, thread))
    const done = promisifyRequest(store.transaction)
    store.transaction.commit?.()
    return done
  })
}

// 沿用 idb-keyval 的默认库名，备份还原和现有对话共用同一个事务范围。
export const chatStore = createStore("keyval-store", "keyval")
export const prefixFor = (accountId: string) => `new-api-chat:${accountId}:`

type Custom = Record<string, unknown>

// 只写本页改过的字段，其余保留存储里的最新值，避免旧标签页覆盖别处刚加的置顶、锁定或项目。
export function mergeCustom(before: Custom, next: Custom, latest: Custom) {
  const merged = { ...latest }
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (JSON.stringify(before[key]) === JSON.stringify(next[key])) continue
    if (next[key] === undefined) delete merged[key]
    else merged[key] = next[key]
  }
  return merged
}

export function createChatStorage(accountId: string) {
  const title = createSimpleTitleAdapter()
  const adapter = createLocalStorageAdapter({
    storage,
    prefix: prefixFor(accountId),
    titleGenerator: { generateTitle(messages) {
      const user = messages.find(m => m.role === "user")
      if (!user || user.metadata.custom.runOutput) return title.generateTitle(messages)
      const content = user.content.map(p => p.type === "text" ? { ...p, text: quotedText(p.text) } : p)
      return title.generateTitle([{ ...user, content }])
    } },
  })
  // 界面当前持有的元数据，与存储比较后才知道本页改了什么。
  const known = new Map<string, Custom>()
  return {
    ...adapter,
    async list() {
      const result = await adapter.list()
      for (const { remoteId, custom } of result.threads) known.set(remoteId, custom ?? {})
      return result
    },
    async fetch(id: string) {
      const thread = await adapter.fetch(id)
      known.set(id, thread.custom ?? {})
      return thread
    },
    async updateCustom(id: string, custom: Custom | undefined) {
      const next = custom ?? {}
      const latest = await adapter.fetch(id).then(thread => thread.custom ?? {}, () => undefined)
      await adapter.updateCustom!(id, latest ? mergeCustom(known.get(id) ?? latest, next, latest) : next)
      known.set(id, next)
    },
  }
}

export async function clearChatStorage(accountId: string): Promise<void> {
  const { forgetDrafts } = await import("./files")
  const prefix = prefixFor(accountId)
  removals.dispatchEvent(new Event(prefix))
  await removeJobs(accountId)
  // 同一事务内删除账号的整个键区间，避免枚举后又写入新的原件。
  await chatStore("readwrite", store => {
    store.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"))
    return promisifyRequest(store.transaction)
  })
  memoryChanges.dispatchEvent(new Event(accountId))
  forgetDrafts(accountId)
}
