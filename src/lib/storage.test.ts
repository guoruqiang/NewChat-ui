import { get, keys, setMany } from "idb-keyval"
import { afterEach, expect, test, vi } from "vitest"
import { clearChatStorage, createChatStorage } from "./storage"

afterEach(() => { Reflect.deleteProperty(navigator, "storage") })

test("会话按账号隔离，清空仅清除当前账号的标题、消息和待删除记录", async () => {
  const first = createChatStorage("aa")
  const second = createChatStorage("aab")
  await first.initialize("one")
  await second.initialize("two")
  await setMany([
    ["new-api-chat:aa:messages:one", "问题"],
    ["new-api-chat:aa:pending-thread-deletions", "[]"],
    ["unrelated", "保留"],
  ])
  expect((await first.list()).threads.map((item) => item.remoteId)).toEqual(["one"])
  await clearChatStorage("aa")
  expect((await keys<string>()).filter((key) => key.startsWith("new-api-chat:aa:"))).toEqual([])
  expect((await second.list()).threads.map((item) => item.remoteId)).toEqual(["two"])
  expect(await get("unrelated")).toBe("保留")
})

test("首次保存对话时申请持久化，每次打开页面只申请一次，被拒绝也不影响保存", async () => {
  const persist = vi.fn(async () => { throw new Error("拒绝保存") })
  Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } })
  vi.resetModules()
  const { storage } = await import("./storage")
  await storage.setItem("new-api-chat:keep:threads", "[]")
  await storage.removeItem("new-api-chat:keep:messages:one")
  expect(persist).not.toHaveBeenCalled()
  await storage.setItem("new-api-chat:keep:messages:one", "问题")
  await storage.setItem("new-api-chat:keep:messages:two", "回答")
  expect(persist).toHaveBeenCalledOnce()
  expect(await get("new-api-chat:keep:messages:two")).toBe("回答")
})

test("导入备份后申请持久化", async () => {
  const persist = vi.fn(async () => true)
  Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } })
  vi.resetModules()
  const { importConversations } = await import("@/features/export/backup")
  await expect(importConversations("restored", JSON.stringify({ format: "new-api-chat/1", conversations: [] }))).rejects.toThrow()
  expect(persist).not.toHaveBeenCalled()
  const message = { id: "q", role: "user", createdAt: "2026-01-01T00:00:00.000Z", content: [{ type: "text", text: "问题" }], metadata: { custom: {} } }
  await importConversations("restored", JSON.stringify({ format: "new-api-chat/1", conversations: [
    { title: "导入", status: "regular", headId: "q", messages: [{ parentId: null, message }] },
  ] }))
  expect(persist).toHaveBeenCalledOnce()
})

test("旧标签页写会话元数据时只改自己动过的字段", async () => {
  const account = "stale"
  const mine = createChatStorage(account)
  await mine.initialize("t", undefined as never)
  await mine.updateCustom!("t", { locked: true, projectId: "p" })
  await mine.list()
  const other = createChatStorage(account)
  await other.list()
  await other.updateCustom!("t", { locked: true, projectId: "p", pinned: 9 })
  await mine.updateCustom!("t", { projectId: "p", lastMessageAt: 5 })
  expect((await other.fetch("t")).custom).toEqual({ projectId: "p", pinned: 9, lastMessageAt: 5 })
  await mine.updateCustom!("t", { lastMessageAt: 6 })
  expect((await mine.fetch("t")).custom).toEqual({ pinned: 9, lastMessageAt: 6 })
})
