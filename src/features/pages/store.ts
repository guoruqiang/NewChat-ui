import { useEffect, useRef, useState } from "react"
import { get, promisifyRequest } from "idb-keyval"
import { chatStore, onHistoryRemoval, prefixFor } from "@/lib/storage"
import { record } from "@/runtime/tasks/plan"
import { picture } from "@/features/artifacts/office/content"

export type Source = { threadId: string; messageId: string }
export type Block = { id: string; source?: Source } & (
  | { type: "paragraph" | "quote"; text: string }
  | { type: "heading"; text: string; level: number }
  | { type: "code"; text: string; language: string }
  | { type: "list"; items: string[] }
  | { type: "table"; rows: string[][] }
  | { type: "image"; image: string; text: string }
)
export type Page = { id: string; title: string; updated: number; blocks: Block[] }
export const pageChanges = new EventTarget()
const pageKey = (account: string) => prefixFor(account) + "pages"

function check(value: unknown): asserts value {
  if (!value) throw new Error("页面数据格式不正确。")
}

const localImage = /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/

export function validPageImage(image: string) {
  if (!localImage.test(image)) return false
  try {
    if (!image.startsWith("data:image/webp")) return !!picture("![](" + image + ")")
    const bytes = atob(image.split(",")[1])
    return bytes.length > 20 && bytes.startsWith("RIFF") && bytes.slice(8, 15) === "WEBPVP8"
  } catch { return false }
}

// 本机读取和备份恢复共用同一份字段白名单。导入只接受图片字节，不接受外部地址。
export function parsePages(data: unknown = []): Page[] {
  check(Array.isArray(data))
  const pages = new Set<string>()
  return data.map((page: unknown) => {
    check(record(page))
    const { id, title, updated, blocks } = page
    check(typeof id === "string" && id && !pages.has(id) && typeof title === "string" && Array.isArray(blocks))
    check(typeof updated === "number" && Number.isFinite(new Date(updated).getTime()))
    pages.add(id)
    const ids = new Set<string>()
    return { id, title, updated, blocks: blocks.map((block: unknown): Block => {
      check(record(block))
      const { type, id, text, items, rows, level, language, image, source } = block
      check(typeof id === "string" && id && !ids.has(id))
      ids.add(id)
      const base: { id: string; source?: Source } = { id }
      if (source !== undefined) {
        check(record(source) && typeof source.threadId === "string" && source.threadId &&
          typeof source.messageId === "string" && source.messageId)
        base.source = { threadId: source.threadId, messageId: source.messageId }
      }
      if (type === "list") {
        check(Array.isArray(items) && items.length && items.every(s => typeof s === "string"))
        return { ...base, type, items }
      }
      if (type === "table") {
        check(Array.isArray(rows) && rows.length && rows.every(r => Array.isArray(r) && r.length &&
          r.length === rows[0].length && r.every(s => typeof s === "string")))
        return { ...base, type, rows }
      }
      if (type === "image") {
        check(typeof image === "string" && (!image || validPageImage(image)) && (text === undefined || typeof text === "string"))
        return { ...base, type, image, text: text ?? "" }
      }
      check(typeof text === "string")
      if (type === "code") {
        check(typeof language === "string" && !/[\r\n`]/.test(language))
        return { ...base, type, text, language }
      }
      if (type === "heading") {
        check(typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 6)
        return { ...base, type, text, level }
      }
      check(type === "paragraph" || type === "quote")
      return { ...base, type, text }
    }) }
  })
}

export async function readPages(account: string) {
  return parsePages(await get(pageKey(account), chatStore))
}

export function nextUpdated(page?: Page) {
  return page && page.updated < 8.64e15 ? Math.max(Date.now(), page.updated + 1) : Date.now()
}

export function usePages(account: string) {
  const [pages, setPages] = useState<Page[]>()
  const unsaved = useRef(new WeakMap<Page, number>())
  const [failed, fail] = useState<"storage" | "changed">()
  useEffect(() => {
    const load = () => readPages(account).then(setPages, () => fail("storage"))
    void load()
    pageChanges.addEventListener(account, load)
    const stop = onHistoryRemoval(account, undefined, () => setPages([]))
    return () => { stop(); pageChanges.removeEventListener(account, load) }
  }, [account])
  function change(transform: (pages: Page[]) => Page[], previous?: Page, editing = !!previous) {
    // 只有手工编辑需要立即回显。新建、追加和删除均在事务成功后更新列表。
    const next = editing ? transform(pages!) : undefined
    if (next) setPages(next)
    // 他页可能已删除某份未保存的手稿。只将它补到本页视图，不写回数据库。
    const drafts = pages!.filter(p => p !== previous && unsaved.current.has(p))
    function withDrafts(saved: Page[]) {
      const merged = saved.map(p => drafts.find(d => d.id === p.id) ?? p)
      for (const draft of drafts) if (!saved.some(p => p.id === draft.id)) merged.push(draft)
      return merged
    }
    return chatStore("readwrite", async store => {
      const key = pageKey(account)
      const saved = parsePages(await promisifyRequest(store.get(key)))
      if (previous && saved.find(p => p.id === previous.id)?.updated !== (unsaved.current.get(previous) ?? previous.updated)) {
        setPages(withDrafts(saved))
        fail("changed")
        return false
      }
      const written = transform(saved)
      store.put(written, key)
      await promisifyRequest(store.transaction)
      if (!editing) setPages(withDrafts(written))
      fail(drafts.length ? "storage" : undefined)
      return true
    }).catch(() => {
      // 保留输入，后续编辑仍与最后一次真正保存的版本比较。
      if (previous && next) {
        const edited = next.find(p => p.id === previous.id)
        if (edited) unsaved.current.set(edited, unsaved.current.get(previous) ?? previous.updated)
      }
      fail("storage")
      return false
    })
  }
  return { pages, change, failed }
}
