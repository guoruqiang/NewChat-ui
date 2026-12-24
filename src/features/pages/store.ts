import { useCallback, useEffect, useRef, useState } from "react"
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
  const view = useRef<Page[]>([])
  // 本页改过、还没确认写入的版本。base 是最后一次真正保存的时间，lost 表示写入失败。
  const unsaved = useRef(new WeakMap<Page, { base: number; lost?: boolean }>())
  const [failed, fail] = useState<"storage" | "changed">()
  const show = useCallback((next: Page[]) => {
    view.current = next
    setPages(next)
  }, [])
  // 手稿只补到本页视图，不写回数据库。每次按当前视图计算，写入期间新产生的手稿也算在内。
  const merge = useCallback((saved: Page[], except?: string) => {
    const drafts = view.current.filter(p => p.id !== except && unsaved.current.has(p))
    return [...saved.map(p => drafts.find(d => d.id === p.id) ?? p), ...drafts.filter(d => !saved.some(p => p.id === d.id))]
  }, [])
  useEffect(() => {
    const load = () => readPages(account).then(saved => show(merge(saved)), () => fail("storage"))
    void load()
    pageChanges.addEventListener(account, load)
    const stop = onHistoryRemoval(account, undefined, () => show([]))
    return () => { stop(); pageChanges.removeEventListener(account, load) }
  }, [account, merge, show])
  function change(transform: (pages: Page[]) => Page[], previous?: Page, editing = !!previous) {
    const base = previous && (unsaved.current.get(previous)?.base ?? previous.updated)
    // 只有手工编辑需要立即回显。新建、追加和删除均在事务成功后更新列表。
    const next = editing ? transform(view.current) : undefined
    const edited = next?.find(p => p.id === previous!.id)
    if (edited) unsaved.current.set(edited, { base: base! })
    if (next) show(next)
    const lose = () => { if (edited) unsaved.current.set(edited, { base: base!, lost: true }) }
    return chatStore("readwrite", async store => {
      const key = pageKey(account)
      const saved = parsePages(await promisifyRequest(store.get(key)))
      if (previous) {
        const current = saved.find(p => p.id === previous.id)
        // 上一次编辑可能刚写成功，也可能失败，两个时间都算本页自己的版本。
        if (!current || current.updated !== previous.updated && current.updated !== base) {
          const removing = !transform(view.current).some(p => p.id === previous.id)
          // 他页改过时以他页为准。他页已删除时没有新内容可显示，保留本页正在写的文字。
          if (!current) lose()
          show(merge(saved, current || removing ? previous.id : undefined))
          fail("changed")
          return false
        }
      }
      const written = transform(saved)
      store.put(written, key)
      await promisifyRequest(store.transaction)
      if (edited) unsaved.current.delete(edited)
      else show(merge(written, previous?.id))
      fail(view.current.some(p => unsaved.current.get(p)?.lost) ? "storage" : undefined)
      return true
    }).catch(() => {
      lose()
      fail("storage")
      return false
    })
  }
  return { pages, change, failed }
}
