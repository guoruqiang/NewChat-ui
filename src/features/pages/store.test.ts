import { act, renderHook, waitFor } from "@testing-library/react"
import { set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { chatStore, prefixFor } from "@/lib/storage"
import { nextUpdated, readPages, usePages, type Page } from "./store"

test("连续写入失败保留输入，恢复时比较最后落库版本，日期上限的页面仍能编辑和读取", async () => {
  const page: Page = { id: "a", title: "原题", blocks: [], updated: 8.64e15 }
  const other: Page = { ...page, id: "b", title: "另一页" }
  await set(prefixFor("edit") + "pages", [page, other], chatStore)
  const { result } = renderHook(() => usePages("edit"))
  await waitFor(() => expect(result.current.pages).toHaveLength(2))
  const fail = () => { throw new DOMException("", "QuotaExceededError") }
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(fail).mockImplementationOnce(fail)
  async function edit(patch: Partial<Page>) {
    const previous = result.current.pages![0]
    const next = { ...previous, ...patch, updated: nextUpdated(previous) }
    await act(async () => { await result.current.change(list => [next, ...list.slice(1)], previous) })
  }
  await edit({ title: "改题" })
  await edit({ blocks: [{ id: "p", type: "paragraph", text: "保留文字" }] })
  expect(result.current.failed).toBe("storage")
  expect(result.current.pages![0]).toMatchObject({ title: "改题", blocks: [{ text: "保留文字" }] })
  expect(await readPages("edit")).toEqual([page, other])
  await edit({ title: "保存成功" })
  expect(result.current.failed).toBeUndefined()
  expect(await readPages("edit")).toEqual([
    { ...page, title: "保存成功", blocks: [{ id: "p", type: "paragraph", text: "保留文字" }], updated: expect.any(Number) },
    other,
  ])
})

test("写入其他页面不覆盖未保存的手稿，也不回滚其他标签的修改", async () => {
  const key = prefixFor("draft") + "pages"
  const a: Page = { id: "a", title: "原题", blocks: [], updated: 1 }
  const b = { ...a, id: "b", title: "旧标题" }
  const c = { ...a, id: "c", title: "待删" }
  await set(key, [a, b, c], chatStore)
  const { result } = renderHook(() => usePages("draft"))
  await waitFor(() => expect(result.current.pages).toHaveLength(3))
  const draft = { ...a, title: "手稿", updated: 2 }
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError") })
  await act(async () => { await result.current.change(list => [draft, ...list.slice(1)], a) })
  const latest = { ...b, updated: 2, title: "另一页最新标题" }
  await set(key, [a, latest, c], chatStore)
  await act(async () => { await result.current.change(list => list.filter(item => item.id !== c.id), c, false) })
  expect(result.current.pages).toEqual([draft, latest])
  expect(result.current.failed).toBe("storage")
  expect(await readPages("draft")).toEqual([a, latest])
  const done = { ...draft, updated: 3 }
  await act(async () => { await result.current.change(list => [done, ...list.slice(1)], draft) })
  expect(await readPages("draft")).toEqual([done, latest])
  expect(result.current.failed).toBeUndefined()
})

test("另一个标签删除 A 后，新建、冲突和删除其他页均保留未保存的 A，不写回原记录", async () => {
  const account = "deleted-draft"
  const key = prefixFor(account) + "pages"
  const a: Page = { id: "a", title: "原稿", blocks: [], updated: 1 }
  const b = { ...a, id: "b", title: "新建" }
  const c = { ...a, id: "c", title: "待删除" }
  await set(key, [a, c], chatStore)
  const { result } = renderHook(() => usePages(account))
  await waitFor(() => expect(result.current.pages).toHaveLength(2))
  const draft = { ...a, title: "手改未保存", updated: 2 }
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError") })
  await act(async () => { await result.current.change(list => [draft, ...list.slice(1)], a) })
  await set(key, [c], chatStore)
  await act(async () => { await result.current.change(list => [b, ...list]) })
  expect(result.current.pages).toContainEqual(draft)
  expect(result.current.failed).toBe("storage")
  expect(await readPages(account)).toEqual([b, c])
  const latest = { ...c, title: "他页更新", updated: 3 }
  await set(key, [b, latest], chatStore)
  await act(async () => { await result.current.change(list => list.filter(p => p.id !== c.id), c, false) })
  expect(result.current.failed).toBe("changed")
  expect(result.current.pages).toContainEqual(draft)
  expect(await readPages(account)).toEqual([b, latest])
  await act(async () => { await result.current.change(list => list.filter(p => p.id !== c.id), latest, false) })
  expect(result.current.failed).toBe("storage")
  expect(result.current.pages).toEqual([b, draft])
  expect(await readPages(account)).toEqual([b])
  await act(async () => { await result.current.change(list => list.filter(p => p.id !== a.id), draft, false) })
  expect(result.current.pages).toEqual([b])
  expect(await readPages(account)).toEqual([b])
})

test("编辑写入失败时与新建重叠，或在他页删除后继续编辑，都保留输入", async () => {
  const account = "overlap"
  const key = prefixFor(account) + "pages"
  const a: Page = { id: "a", title: "原稿", blocks: [], updated: 1 }
  const b = { ...a, id: "b", title: "新建" }
  await set(key, [a], chatStore)
  const { result } = renderHook(() => usePages(account))
  await waitFor(() => expect(result.current.pages).toHaveLength(1))
  const draft = { ...a, title: "手稿", updated: 2 }
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError") })
  await act(async () => { await Promise.all([result.current.change(() => [draft], a), result.current.change(list => [b, ...list])]) })
  expect(result.current.pages).toEqual([b, draft])
  expect(result.current.failed).toBe("storage")
  await set(key, [b], chatStore)
  const more = { ...draft, title: "手稿继续写", updated: 3 }
  await act(async () => { await result.current.change(list => list.map(p => p.id === "a" ? more : p), draft) })
  expect(result.current.failed).toBe("changed")
  expect(result.current.pages).toEqual([b, more])
  expect(await readPages(account)).toEqual([b])
  await act(async () => { await result.current.change(list => list.filter(p => p.id !== "a"), more, false) })
  expect(result.current.pages).toEqual([b])
})

test("新建先开始、编辑后开始时，新建完成不会把正在写入的文字换回旧内容", async () => {
  const account = "pending"
  const a: Page = { id: "a", title: "原稿", blocks: [], updated: 1 }
  const b = { ...a, id: "b", title: "新建" }
  await set(prefixFor(account) + "pages", [a], chatStore)
  const { result } = renderHook(() => usePages(account))
  await waitFor(() => expect(result.current.pages).toHaveLength(1))
  const draft = { ...a, title: "正在写", updated: 2 }
  await act(async () => { await Promise.all([
    result.current.change(list => [b, ...list]), result.current.change(list => list.map(p => p.id === "a" ? draft : p), a),
  ]) })
  expect(result.current.pages).toEqual([b, draft])
  expect(result.current.failed).toBeUndefined()
  expect(await readPages(account)).toEqual([b, draft])
})
