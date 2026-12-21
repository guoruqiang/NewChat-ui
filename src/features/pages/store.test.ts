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
