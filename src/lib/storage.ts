import {
  createLocalStorageAdapter,
  createSimpleTitleAdapter,
  type AsyncStorageLike,
} from "@assistant-ui/core/react"
import { createStore, del, get, promisifyRequest, set } from "idb-keyval"
import { quotedText } from "@/runtime/quoted-text"

export const memoryChanges = new EventTarget()
export const messageChanges = new EventTarget()
export const historyErrors = new EventTarget()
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

async function write(key: string, value?: string) {
  try {
    const match = /^new-api-chat:([^:]+):messages:(.+)$/.exec(key)
    if (match && (value === undefined || value.includes('"fileId":') || value.includes('"scanPages":'))) {
      if (value === undefined) removals.dispatchEvent(new Event(key))
      const { writeMessages } = await import("./files")
      await writeMessages(match[1], match[2], value)
    } else if (value === undefined) await del(key, chatStore)
    else await set(key, value, chatStore)
    if (match) messageChanges.dispatchEvent(new CustomEvent(match[1], { detail: match[2] }))
  } catch (error) {
    historyErrors.dispatchEvent(new Event("error"))
    throw error
  }
}

export const storage: AsyncStorageLike = {
  async getItem(key) {
    const raw = await get<string>(key, chatStore)
    if (!raw?.includes('"scanPages":')) return raw ?? null
    const match = /^new-api-chat:([^:]+):messages:(.+)$/.exec(key)
    if (!match) return raw
    const { loadScans } = await import("@/features/attachments/scans")
    return loadScans(match[1], match[2], raw)
  },
  setItem: write,
  removeItem: write,
}

// 沿用 idb-keyval 的默认库名，备份还原和现有对话共用同一个事务范围。
export const chatStore = createStore("keyval-store", "keyval")
export const prefixFor = (accountId: string) => `new-api-chat:${accountId}:`

export function createChatStorage(accountId: string) {
  const title = createSimpleTitleAdapter()
  return createLocalStorageAdapter({
    storage,
    prefix: prefixFor(accountId),
    titleGenerator: { generateTitle(messages) {
      const user = messages.find(m => m.role === "user")
      if (!user || user.metadata.custom.runOutput) return title.generateTitle(messages)
      const content = user.content.map(p => p.type === "text" ? { ...p, text: quotedText(p.text) } : p)
      return title.generateTitle([{ ...user, content }])
    } },
  })
}

export async function clearChatStorage(accountId: string): Promise<void> {
  const { forgetDrafts } = await import("./files")
  const prefix = prefixFor(accountId)
  removals.dispatchEvent(new Event(prefix))
  // 同一事务内删除账号的整个键区间，避免枚举后又写入新的原件。
  await chatStore("readwrite", store => {
    store.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"))
    return promisifyRequest(store.transaction)
  })
  memoryChanges.dispatchEvent(new Event(accountId))
  forgetDrafts(accountId)
}
