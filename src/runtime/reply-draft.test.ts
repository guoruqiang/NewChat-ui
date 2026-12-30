import { get, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { chatStore, clearChatStorage, createChatStorage, historyErrors, prefixFor, readMessages, replyDraftKey, storage } from "@/lib/storage"
import { withReplyDraft } from "@/lib/reply-drafts"
import { ReplyDraft } from "./reply-draft"

const text = (value: string) => [{ type: "text" as const, text: value }]
const question = { id: "q", role: "user", createdAt: new Date().toISOString(), content: text("问题"), metadata: { custom: {} }, attachments: [] }

async function thread(account = "draft") {
  await clearChatStorage(account)
  const history = createChatStorage(account)
  const { remoteId } = await history.initialize(crypto.randomUUID())
  const key = prefixFor(account) + "messages:" + remoteId
  await set(key, JSON.stringify({ headId: "q", messages: [{ parentId: null, message: question }] }), chatStore)
  const draft = () => get<{ parentId: string; message: { content: unknown[] } }>(replyDraftKey(account, remoteId), chatStore)
  const merged = async () => JSON.parse((await storage.getItem(key)) ?? "{}")
  const target = { account, threadId: remoteId, parentId: "q", messageId: "a" }
  return { history, remoteId, key, draft, merged, target, account }
}

function hide(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" })
}

test("页面冻结、隐藏或关闭时立即写入，读取会话时补上这条回答，生成和搜索状态不写入", async () => {
  for (const event of ["freeze", "visibilitychange", "pagehide"]) {
    const { merged, draft: saved, key, target } = await thread()
    const draft = new ReplyDraft(target, 60_000)
    draft.update([{ type: "reasoning", text: "想" }, ...text("半段"), { type: "data", name: "searching", data: "网页" },
      { type: "data", name: "drawing", data: "" }], { mode: "chat", requiredTools: ["web_search"] })
    ;(event === "pagehide" ? window : document).dispatchEvent(new Event(event))
    await vi.waitFor(async () => expect(await saved()).toBeDefined())
    // 会话记录本身没有被改写。
    expect(JSON.parse((await get<string>(key, chatStore))!).messages).toHaveLength(1)
    const repo = await merged()
    expect(repo.headId).toBe("a")
    expect(repo.messages[1]).toMatchObject({ parentId: "q", message: {
      id: "a", role: "assistant", content: [{ type: "reasoning", text: "想" }, { type: "text", text: "半段" }],
      status: { type: "incomplete", reason: "error", error: { code: "network" } },
      metadata: { custom: { mode: "chat", requiredTools: ["web_search"], replyDraft: true } },
    } })
    await draft.close()
  }
})

test("前台合并写入，后台每段立即写入，关闭后不再写入", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  try {
    const { draft: saved, target } = await thread()
    const draft = new ReplyDraft(target, 300)
    draft.update(text("一"), {})
    draft.update(text("一二"), {})
    expect(await saved()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(300)
    await vi.waitFor(async () => expect(JSON.stringify(await saved())).toContain("一二"))

    // 后台的定时器可能暂停，不能依赖它。
    hide(true)
    draft.update(text("一二三"), {})
    await vi.waitFor(async () => expect(JSON.stringify(await saved())).toContain("一二三"))
    draft.update(text("一二三四"), {})
    await vi.waitFor(async () => expect(JSON.stringify(await saved())).toContain("一二三四"))

    await draft.close()
    draft.update(text("关闭后"), {})
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(5000)
    expect(JSON.stringify(await saved())).not.toContain("关闭后")
  } finally {
    hide(false)
    vi.useRealTimers()
  }
})

test("后端受理后放慢存档，4 秒内 10 段正文不写入，切到后台也不逐段写", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const put = vi.spyOn(IDBObjectStore.prototype, "put")
  try {
    const { draft: saved, target } = await thread()
    const draft = new ReplyDraft(target, 300)
    draft.relax()
    put.mockClear()
    for (let i = 1; i <= 10; i++) {
      hide(i > 5)
      draft.update(text("段".repeat(i)), {})
      await vi.advanceTimersByTimeAsync(400)
    }
    expect(put).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(async () => expect((await saved())?.message.content).toEqual(text("段".repeat(10))))
    expect(put).toHaveBeenCalledOnce()
    await draft.close()
  } finally {
    hide(false)
    put.mockRestore()
    vi.useRealTimers()
  }
})

test("运行时写入最终结果后删除存档，合并后又被写回会话的存档仍以最新存档为准", async () => {
  const { merged, draft: saved, target, key } = await thread()
  const draft = new ReplyDraft(target, 60_000)
  draft.update(text("半段"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await saved()).toBeDefined())

  // 运行时更新标题等写入会把合并后的记录写回会话，此时存档继续保留，后续存档覆盖它。
  await storage.setItem(key, JSON.stringify(await merged()))
  expect(await saved()).toBeDefined()
  draft.update(text("半段更多"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(JSON.stringify(await merged())).toContain("半段更多"))
  expect((await merged()).messages).toHaveLength(2)
  await draft.close()

  // 运行时写入同一编号的最终结果后，存档被删除。
  const final = { id: "a", role: "assistant", createdAt: new Date().toISOString(), content: text("完整回答"),
    status: { type: "complete", reason: "stop" }, metadata: { custom: {} } }
  const repo = await merged()
  repo.messages[1] = { parentId: "q", message: final }
  await storage.setItem(key, JSON.stringify(repo))
  await vi.waitFor(async () => expect(await saved()).toBeUndefined())
  expect((await merged()).messages[1].message.content).toEqual(text("完整回答"))
})

test("存档不覆盖会话里已写入的最终结果，父消息不存在时不补上", () => {
  const draft = { parentId: "q", message: { id: "a", content: text("旧存档"), metadata: { custom: { replyDraft: true } } } }
  const final = JSON.stringify({ headId: "a", messages: [{ parentId: null, message: question },
    { parentId: "q", message: { id: "a", content: text("最终"), metadata: { custom: {} } } }] })
  expect(withReplyDraft(final, draft)).toBe(final)
  const orphan = JSON.stringify({ headId: "x", messages: [{ parentId: null, message: { ...question, id: "x" } }] })
  expect(withReplyDraft(orphan, draft)).toBe(orphan)
  // 用户已切到其他分支时补上回答，但不改变当前分支。
  const other = JSON.stringify({ headId: "b", messages: [{ parentId: null, message: question },
    { parentId: "q", message: { id: "b", content: text("另一条"), metadata: { custom: {} } } }] })
  const repo = JSON.parse(withReplyDraft(other, draft)!)
  expect(repo.headId).toBe("b")
  expect(repo.messages).toHaveLength(3)
})

test("搜索、备份和资料库直接读取时也能看到存档", async () => {
  const { draft: saved, target, remoteId, account } = await thread()
  const draft = new ReplyDraft(target, 60_000)
  draft.update(text("存档正文"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await saved()).toBeDefined())
  const [raw] = await readMessages(account, [remoteId])
  expect(raw).toContain("存档正文")
  const { exportConversations } = await import("@/features/export/backup")
  const backup = JSON.parse(await exportConversations(account))
  expect(JSON.stringify(backup.conversations[0].messages)).toContain("存档正文")
  // 备份只保留白名单内的元数据，存档标记不会随备份带走。
  expect(JSON.stringify(backup)).not.toContain("replyDraft")
  await draft.close()
})

test("删除会话或清空记录时删除存档，之后不再写回", async () => {
  const { history, remoteId, draft: saved, target, key, account } = await thread()
  const draft = new ReplyDraft(target, 60_000)
  draft.update(text("删除前"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await saved()).toBeDefined())
  await history.delete(remoteId)
  expect(await saved()).toBeUndefined()
  draft.update(text("删除后"), {})
  window.dispatchEvent(new Event("pagehide"))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(await saved()).toBeUndefined()
  expect(await get(key, chatStore)).toBeUndefined()

  const other = await thread(account)
  const next = new ReplyDraft(other.target, 60_000)
  next.update(text("清空前"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await other.draft()).toBeDefined())
  await clearChatStorage(account)
  next.update(text("清空后"), {})
  window.dispatchEvent(new Event("pagehide"))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(await other.draft()).toBeUndefined()
})

test("存储失败时提示，不影响后续写入", async () => {
  const { target, draft: saved } = await thread()
  const errors = vi.fn()
  historyErrors.addEventListener("error", errors)
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => { throw new DOMException("空间不足", "QuotaExceededError") })
  const draft = new ReplyDraft(target, 60_000)
  draft.update(text("内容"), {})
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(() => expect(errors).toHaveBeenCalledOnce())
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await saved()).toBeDefined())
  expect(put).toHaveBeenCalled()
  await draft.close()
  historyErrors.removeEventListener("error", errors)
})

test("临时聊天不创建存档", async () => {
  const { login, mockChat } = await import("@/test/chat")
  const { site } = await import("@/config/site")
  const { createModelAdapter } = await import("./model-adapter")
  await login()
  mockChat("临时回答")
  const put = vi.spyOn(IDBObjectStore.prototype, "put")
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
  expect(put.mock.calls.some(([, key]) => String(key).includes("reply-draft:"))).toBe(false)
})
