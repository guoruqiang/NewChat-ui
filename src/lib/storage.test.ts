import { get, keys, setMany } from "idb-keyval"
import { expect, test } from "vitest"
import { clearChatStorage, createChatStorage } from "./storage"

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
