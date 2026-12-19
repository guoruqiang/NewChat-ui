import { getFileDataURL } from "@assistant-ui/core/internal"
import { get } from "idb-keyval"
import { chatStore, prefixFor } from "@/lib/storage"
import type { DocumentInfo } from "./limits"

type Scan = {
  id: string
  name: string
  info?: DocumentInfo
  content: { type: string; image?: string }[]
}
type RecordItem = { messages: { message: { attachments?: Scan[] } }[] }
type Pages = Map<string, Blob[]>

const scanKey = (account: string, thread: string) => prefixFor(account) + "scans:" + thread

function scans(repo: RecordItem) {
  return repo.messages.flatMap(item => item.message.attachments?.filter(a => a.info?.scanPages) ?? [])
}

// 扫描页是处理后的图片。与会话一起提交或删除，消息记录只保留附件编号和页数。
export function storeScans(store: IDBObjectStore, account: string, thread: string, raw?: string) {
  const key = scanKey(account, thread)
  if (!raw?.includes('"scanPages":')) {
    store.delete(key)
    return raw
  }
  const pages: Pages = new Map()
  const repo: RecordItem = JSON.parse(raw)
  for (const attachment of scans(repo)) {
    const images = attachment.content.map(part => {
      const url = part.image
      if (!url || !/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw new Error("扫描页图片无效。")
      const bytes = Uint8Array.from(atob(url.split(",")[1]), c => c.charCodeAt(0))
      return new Blob([bytes], { type: url.slice(5, url.indexOf(";")) })
    })
    pages.set(attachment.id, images)
    attachment.content = []
  }
  store.put(pages, key)
  return JSON.stringify(repo)
}

// 仅在本机读取对话、资料库和备份时恢复 assistant-ui 需要的图片格式。
export async function loadScans(account: string, thread: string, raw: string) {
  if (!raw.includes('"scanPages":')) return raw
  const pages = await get<Pages>(scanKey(account, thread), chatStore)
  const repo: RecordItem = JSON.parse(raw)
  for (const attachment of scans(repo)) {
    const images = pages?.get(attachment.id)
    if (!images) continue
    attachment.content = await Promise.all(images.map(async blob => ({
      type: "image", filename: attachment.name,
      image: await getFileDataURL(new File([blob], attachment.name, { type: blob.type })),
    })))
  }
  return JSON.stringify(repo)
}
