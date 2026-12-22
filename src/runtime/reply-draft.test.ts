import { get, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { chatStore, clearChatStorage, createChatStorage, prefixFor } from "@/lib/storage"
import { ReplyDraft } from "./reply-draft"

const text = (value: string) => [{ type: "text" as const, text: value }]

async function thread(account = "draft") {
  await clearChatStorage(account)
  const storage = createChatStorage(account)
  const { remoteId } = await storage.initialize(crypto.randomUUID())
  const key = prefixFor(account) + "messages:" + remoteId
  const question = { id: "q", role: "user", createdAt: new Date().toISOString(), content: text("问题"), metadata: { custom: {} }, attachments: [] }
  await set(key, JSON.stringify({ headId: "q", messages: [{ parentId: null, message: question }] }), chatStore)
  const read = async () => JSON.parse((await get<string>(key, chatStore)) ?? "{}")
  const target = { account, threadId: remoteId, parentId: "q", messageId: "a" }
  return { storage, remoteId, key, read, target }
}

test("页面冻结、隐藏或关闭时立即写入已收到的内容，生成和搜索状态不写入", async () => {
  for (const event of ["freeze", "visibilitychange", "pagehide"]) {
    const { read, target } = await thread()
    const draft = new ReplyDraft(target, 60_000)
    draft.update([{ type: "reasoning", text: "想" }, ...text("半段"), { type: "data", name: "searching", data: "网页" },
      { type: "data", name: "drawing", data: "" }], { mode: "chat", requiredTools: ["web_search"] })
    ;(event === "pagehide" ? window : document).dispatchEvent(new Event(event))
    await vi.waitFor(async () => expect((await read()).messages).toHaveLength(2))
    const saved = await read()
    expect(saved.headId).toBe("a")
    expect(saved.messages[1]).toMatchObject({ parentId: "q", message: {
      id: "a", role: "assistant", content: [{ type: "reasoning", text: "想" }, { type: "text", text: "半段" }],
      status: { type: "incomplete", reason: "error", error: { code: "network" } },
      metadata: { custom: { mode: "chat", requiredTools: ["web_search"] } },
    } })
    await draft.close()
  }
})

test("连续分片合并写入，关闭后等待写完且不再写入", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  try {
    const { read, target } = await thread()
    const draft = new ReplyDraft(target, 1000)
    draft.update(text("一"), {})
    draft.update(text("一二"), {})
    expect((await read()).messages).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => expect(JSON.stringify(await read())).toContain("一二"))
    draft.update(text("一二三"), {})
    await draft.close()
    draft.update(text("一二三四"), {})
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(5000)
    expect(JSON.stringify(await read())).not.toContain("一二三")
  } finally {
    vi.useRealTimers()
  }
})

test("提问尚未写入时稍后重试，会话删除后不再写回", async () => {
  const { key, read, target, storage, remoteId } = await thread()
  const raw = await get<string>(key, chatStore)
  await set(key, JSON.stringify({ messages: [] }), chatStore)
  const draft = new ReplyDraft(target, 0)
  draft.update(text("等待提问"), {})
  await new Promise(resolve => setTimeout(resolve, 50))
  expect((await read()).messages).toHaveLength(0)
  await set(key, raw!, chatStore)
  await vi.waitFor(async () => expect(JSON.stringify(await read())).toContain("等待提问"))

  await storage.delete(remoteId)
  draft.update(text("删除后"), {})
  document.dispatchEvent(new Event("visibilitychange"))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(await get(key, chatStore)).toBeUndefined()
  await draft.close()
})

test("存储失败时提示，不影响后续写入", async () => {
  const { target } = await thread()
  const errors = vi.fn()
  const { historyErrors } = await import("@/lib/storage")
  historyErrors.addEventListener("error", errors)
  const recovery = await import("./tasks/recovery")
  const save = vi.spyOn(recovery, "saveProgress").mockRejectedValueOnce(new Error("空间不足"))
  const draft = new ReplyDraft(target, 60_000)
  draft.update(text("内容"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(() => expect(errors).toHaveBeenCalledOnce())
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  await draft.close()
  historyErrors.removeEventListener("error", errors)
})

test("临时聊天和没有会话编号的运行不创建存档", async () => {
  const { login, mockChat } = await import("@/test/chat")
  const { site } = await import("@/config/site")
  const { createModelAdapter } = await import("./model-adapter")
  await login()
  mockChat("临时回答")
  const recovery = await import("./tasks/recovery")
  const save = vi.spyOn(recovery, "saveProgress")
  // 临时聊天不传 projectId，与 App.tsx 中 TemporaryChat 的用法一致。
  const adapter = createModelAdapter(undefined, () => "temporary-thread")
  const run = adapter.run({
    messages: [{ id: "q", role: "user", createdAt: new Date(), content: text("问题"), attachments: [],
      metadata: { custom: {} }, status: { type: "complete", reason: "unknown" } } as never],
    abortSignal: new AbortController().signal, runConfig: {},
    context: { config: { modelName: site.defaultModel } },
    unstable_threadId: "temporary-thread", unstable_parentId: "q", unstable_assistantMessageId: "a",
    unstable_getMessage: () => { throw new Error("未使用") },
  }) as AsyncGenerator
  for await (const _ of run) window.dispatchEvent(new Event("pagehide"))
  expect(save).not.toHaveBeenCalled()
})
