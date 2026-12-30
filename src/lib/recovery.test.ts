import { get, set } from "idb-keyval"
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
import type { ThreadAssistantMessage } from "@assistant-ui/react"
import { configureSite } from "@/config/site"
import { startAttention } from "@/features/attention/store"
import { authStore } from "@/features/auth/auth-store"
import { readUsage } from "@/features/usage/store"
import type { TaskState } from "@/runtime/tasks/state"
import { callTool, event, say, startBackend, type Backend, type Call } from "@/test/backend"
import { login } from "@/test/chat"
import { installLocks } from "@/test/locks"
import { testConfig } from "@/test/site"
import { timing } from "./api/backend"
import { apiClient } from "./api/client"
import type { ImageJob } from "./image-jobs"
import { collectedIn, recoveryEvents, stopCollecting, viewers, type Merged } from "./image-progress"
import { collectable, pace, pendingThreads, startRecovery } from "./recovery"
import { listReplies, liveReplies, type ReplyJob } from "./reply-jobs"
import { chatStore, prefixFor, saveReplyDraft, settledReplies } from "./storage"
import type { ChatRequest, Session } from "./types"

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
let backend: Backend
let session: Session
let locks: ReturnType<typeof installLocks>
let count = 0
let stops: (() => void)[] = []
beforeAll(async () => { backend = await startBackend(() => {}) })
afterAll(() => backend.close())
beforeEach(async () => {
  Object.assign(timing, { stall: 40_000, patience: 60 * 60_000, retry: 5, unknown: 50 })
  Object.assign(pace, { background: 2, publish: 5, settle: 10 })
  configureSite({ ...testConfig, backend: true }, location.origin)
  locks = installLocks()
  session = await login("sk-recover-" + ++count)
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => backend.fetch(path, init))
})
afterEach(() => {
  stops.forEach(stop => stop())
  stops = []
  viewers.clear()
  liveReplies.clear()
  settledReplies.clear()
  locks.remove()
  configureSite(testConfig, location.origin)
})

const key = (thread = "thread") => prefixFor(session.accountId) + "messages:" + thread
const question = { parentId: null, message: { id: "question", role: "user", content: [{ type: "text", text: "问" }] } }
const store = (messages: object[] = [], thread = "thread") =>
  set(key(thread), JSON.stringify({ headId: "question", messages: [question, ...messages] }), chatStore)
const repo = async (thread = "thread") => JSON.parse((await get<string>(key(thread), chatStore))!)
const answer = async (thread = "thread"): Promise<ThreadAssistantMessage | undefined> =>
  (await repo(thread)).messages.find((item: { message: { id: string } }) => item.message.id === "answer")?.message
const records = () => listReplies(session.accountId)
const exists = async (id: string) =>
  (await backend.fetch("/backend/jobs/" + id, { headers: { authorization: "Bearer " + session.apiKey } })).headers.get("x-job-state")
const usage = async () => (await readUsage(session.accountId)).reduce((sum, row) => sum + row.requests, 0)
const start = (...args: Parameters<typeof startRecovery>) => { stops.push(startRecovery(...args)) }

/** 提交后等后端受理，然后按关闭网页处理。 */
async function leave(values: Partial<ChatRequest> = {}) {
  const close = new AbortController()
  const stream = apiClient.streamChat({
    model: "test", signal: close.signal, messages: [{ role: "user", content: "问" }], threadId: "thread", enabledTools: [], ...values,
    reply: { parentId: "question", messageId: "answer", custom: { mode: "chat", effort: "low" },
      prepare: async () => ({ reasoning: "", text: "", extra: [], sources: [] }),
      accepted: () => close.abort(Object.assign(new DOMException("离开", "AbortError"), { detach: true })), ...values.reply },
  })
  for await (const _ of stream) { /* 收到的内容随页面丢失 */ }
  // 重新打开页面后，这些只在内存里的标记不存在。
  liveReplies.clear()
  settledReplies.clear()
  const [record] = await records()
  return record
}
/** 等测试放行后再回答。 */
function gate(reply: (call: Call) => unknown) {
  let open!: () => void
  const ready = new Promise<void>(done => { open = done })
  backend.answer(async call => { await ready; await reply(call) })
  return open
}
const finished = (thread = "thread") => vi.waitFor(async () => {
  expect(await records()).toEqual([])
  expect(await answer(thread)).toBeDefined()
}, { timeout: 2000 })

test("关闭网页后取回两种协议的完整回答，只请求一次上游，只计一次用量，后端随后清空", async () => {
  for (const protocol of ["responses", "chat"] as const) {
    await store()
    const open = gate(call => say(call, ["完整", "回答"]))
    const before = await usage()
    const { id } = await leave({ protocol })
    expect(await answer()).toBeUndefined()
    const merged = vi.fn()
    recoveryEvents.addEventListener("merged", merged)
    start(session)
    await vi.waitFor(() => expect(collectedIn("thread")).toMatchObject({ messageId: "answer", parentId: "question" }))
    open()
    await finished()
    expect(await answer()).toMatchObject({ role: "assistant", content: [{ type: "text", text: "完整回答" }],
      status: { type: "complete", reason: "stop" }, metadata: { custom: { mode: "chat", effort: "low" } } })
    expect((await repo()).headId).toBe("answer")
    expect(await usage()).toBe(before + 1)
    await vi.waitFor(async () => expect(await exists(id)).toBe("none"))
    expect(backend.calls).toHaveLength(1)
    await vi.waitFor(() => expect(merged).toHaveBeenCalled())
    expect((merged.mock.calls[0][0] as CustomEvent<Merged>).detail).toEqual({ threadId: "thread", parentId: "question", messageId: "answer" })
    expect(collectedIn("thread")).toBeUndefined()
    recoveryEvents.removeEventListener("merged", merged)
    stops.pop()!()
  }
})

test("接在之前几轮的内容后面，保留已合并的图片，存档被最终内容取代", async () => {
  const picture = { type: "image", image: png, providerMetadata: { newchat: { job: "drawn" } } } as const
  await store()
  backend.answer(call => say(call, ["后文"]))
  await leave({ reply: { parentId: "question", messageId: "answer", prepare: async () => ({ reasoning: "想", text: "前文，", extra: [], sources: [] }) } })
  await saveReplyDraft(session.accountId, "thread", { parentId: "question", message: { id: "answer", role: "assistant",
    content: [{ type: "text", text: "前文，后" }, picture], status: { type: "incomplete" }, metadata: { custom: { replyDraft: true } } } })
  start(session)
  await finished()
  const message = await answer()
  expect(message).toMatchObject({ content: [{ type: "reasoning", text: "想" }, { type: "text", text: "前文，后文" }, picture], status: { type: "complete" } })
  expect(message!.metadata.custom.replyDraft).toBeUndefined()
  expect(await get(prefixFor(session.accountId) + "reply-draft:thread", chatStore)).toBeUndefined()
})

test("模型要求调用工具时不执行，说明没有做完。只差图片时不算出错", async () => {
  await store()
  backend.answer(call => callTool(call, "web_run", { search_query: [] }))
  await leave()
  start(session)
  await finished()
  expect(await answer()).toMatchObject({ content: [], status: { type: "incomplete", reason: "error", error: { code: "server", message: "关闭网页时工具还没执行完，回答没有做完。请重试。" } } })
  stops.pop()!()

  await store([], "drawing")
  backend.answer(call => callTool(call, "generate_image", { prompt: "云" }))
  await leave({ threadId: "drawing" })
  start(session)
  await vi.waitFor(async () => expect(await records()).toEqual([]))
  // 没有正文时不留空白回答，等图片取回后再写。
  expect(await answer("drawing")).toBeUndefined()
  expect(backend.calls).toHaveLength(1)
})

test("上游报错时写入原因。401 先记下结果再让登录失效，重新登录后不会反复过期", async () => {
  await store()
  backend.answer(call => call.res.writeHead(429, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"限流\"}}"))
  await leave()
  start(session)
  await finished()
  expect(await answer()).toMatchObject({ status: { reason: "error", error: { code: "rate", statusCode: 429, message: expect.stringContaining("HTTP 429 限流") } } })
  stops.pop()!()

  await store([], "expired")
  backend.answer(call => call.res.writeHead(401, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"密钥无效\"}}"))
  const { apiKey } = session
  await leave({ threadId: "expired" })
  start(session)
  await vi.waitFor(() => expect(authStore.getSession()).toBeNull())
  expect((await answer("expired"))?.status).toMatchObject({ reason: "error", error: { code: "auth" } })
  session = await login(apiKey)
  expect(await records()).toEqual([])
})

test("后端已过期时保留本机存档里的内容，说明可能已计费，计一次请求", async () => {
  await store()
  backend.answer(call => say(call, ["回答"]))
  const { id } = await leave()
  await backend.fetch("/backend/jobs/" + id, { method: "DELETE", headers: { authorization: "Bearer " + session.apiKey } })
  await saveReplyDraft(session.accountId, "thread", { parentId: "question", message: { id: "answer", role: "assistant",
    content: [{ type: "text", text: "开头" }], status: { type: "incomplete" }, metadata: { custom: { replyDraft: true } } } })
  start(session)
  await finished()
  expect(await answer()).toMatchObject({ content: [{ type: "text", text: "开头" }],
    status: { error: { code: "network", message: "无法取回完整回答。已保留收到的内容，渠道可能已计费。" } } })
  expect(await usage()).toBe(1)
  expect(backend.calls).toHaveLength(1)
})

test("在线时已写入最终结果的只清理，不改内容，不重复计用量", async () => {
  backend.answer(call => say(call, ["回答"]))
  await store()
  const { id } = await leave()
  await store([{ parentId: "question", message: { id: "answer", role: "assistant", content: [{ type: "text", text: "最终" }],
    status: { type: "complete", reason: "stop" }, metadata: { custom: {} } } }])
  start(session)
  await finished()
  expect((await answer())?.content).toEqual([{ type: "text", text: "最终" }])
  await vi.waitFor(async () => expect(await exists(id)).toBe("none"))
})

test("用户停止取回时中断上游，保留已收到的内容并标为已停止", async () => {
  await store()
  backend.answer(call => call.res.writeHead(200, { "content-type": "text/event-stream" })
    .write(event({ type: "response.output_text.delta", delta: "开头" })))
  await leave()
  start(session)
  await vi.waitFor(() => expect(collectedIn("thread")?.parts).toEqual([{ type: "text", text: "开头" }]))
  stopCollecting("answer")
  await finished()
  expect(await answer()).toMatchObject({ content: [{ type: "text", text: "开头" }], status: { type: "incomplete", reason: "cancelled" } })
  await vi.waitFor(() => expect(backend.calls[0].closed).toBe(true))
  expect(await usage()).toBe(1)
})

test("一直连不上时保留记录，恢复网络后接着取", async () => {
  await store()
  backend.answer(call => say(call, ["回答"]))
  await leave()
  timing.patience = 200
  const send = globalThis.fetch
  const offline = vi.fn(async () => { throw new TypeError("Failed to fetch") })
  vi.stubGlobal("fetch", offline)
  start(session)
  await vi.waitFor(() => expect(collectedIn("thread")).toBeDefined())
  await vi.waitFor(() => expect(collectedIn("thread")).toBeUndefined())
  expect(await records()).toHaveLength(1)
  const { length } = offline.mock.calls
  await new Promise(done => setTimeout(done, 60))
  // 没有外部变化时不原地重试。
  expect(offline).toHaveBeenCalledTimes(length)
  vi.stubGlobal("fetch", send)
  window.dispatchEvent(new Event("online"))
  await finished()
  expect((await answer())?.status.type).toBe("complete")
})

const thread = (id: string, live = false, main = false) => {
  const viewer = { threadId: () => id, live: () => live, main: () => main }
  viewers.add(viewer)
  return viewer
}
/** 直接写入待取记录，后端没有对应编号。 */
const plant = (values: Partial<ReplyJob>) => {
  const job: ReplyJob = { id: crypto.randomUUID(), created: Date.now(), threadId: "thread", parentId: "question", messageId: "answer",
    keyId: session.accountId, model: "test", protocol: "responses", ...values }
  return set(prefixFor(session.accountId) + "reply-job:" + job.threadId + ":" + job.messageId + ":main", job, chatStore)
}

test("锁定和归档的会话等打开后再取，别的密钥不取，本页正在生成的跳过", async () => {
  for (const id of ["locked", "archived", "other", "live", "plain"]) {
    await store([], id)
    await plant({ threadId: id, keyId: id === "other" ? "another" : session.accountId })
  }
  await set(prefixFor(session.accountId) + "threads", JSON.stringify([
    { remoteId: "locked", status: "regular", custom: { locked: true } }, { remoteId: "archived", status: "archived" }, { remoteId: "plain", status: "regular" },
  ]), chatStore)
  thread("live", true)
  start(session)
  const left = async () => (await records()).map(job => job.threadId).sort()
  await vi.waitFor(async () => expect(await left()).toEqual(["archived", "live", "locked", "other"]))
  await new Promise(done => setTimeout(done, 30))
  expect(await left()).toEqual(["archived", "live", "locked", "other"])
  thread("locked")
  recoveryEvents.dispatchEvent(new Event("scan"))
  await vi.waitFor(async () => expect(await left()).toEqual(["archived", "live", "other"]))
})

test("后台同时最多取两条，当前会话不排队", async () => {
  const seen: string[] = []
  const open: (() => void)[] = []
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    if (init.method) return backend.fetch(path, init)
    seen.push(path.split("/")[3].split("?")[0])
    return new Promise(done => open.push(() => done(new Response(null, { status: 404, headers: { "x-job-state": "none" } }))))
  })
  for (const [index, id] of ["a", "b", "c", "current"].entries()) {
    await store([], id)
    await plant({ id, threadId: id, messageId: "answer-" + id, created: Date.now() - index * 1000 })
  }
  thread("current", false, true)
  start(session)
  await vi.waitFor(() => expect(seen).toHaveLength(3))
  expect(seen).toEqual(["current", "a", "b"])
  open[1]()
  await vi.waitFor(() => expect(seen).toEqual(["current", "a", "b", "c"]))
  open.forEach(done => done())
  await vi.waitFor(async () => expect(await records()).toEqual([]))
})

test("另一个标签页正在处理时只等待，对方结束后通知会话刷新，没做完就接手", async () => {
  await store()
  backend.answer(call => say(call, ["回答"]))
  await leave()
  const [record] = await records()
  let release!: () => void
  void navigator.locks.request("nwafu:reply:answer:main", () => new Promise<void>(done => { release = done }))
  const merged = vi.fn()
  recoveryEvents.addEventListener("merged", merged)
  start(session)
  await vi.waitFor(() => expect(collectedIn("thread")).toMatchObject({ messageId: "answer" }))
  expect(await records()).toEqual([record])
  release()
  await finished()
  expect((await answer())?.content).toEqual([{ type: "text", text: "回答" }])
  expect(merged.mock.calls.length).toBeGreaterThanOrEqual(2)
  recoveryEvents.removeEventListener("merged", merged)
})

test("自动返回只算仍取得到、没有被其他标签页占用的会话，图片和文字一起排序", async () => {
  const minutes = (n: number) => Date.now() - n * 60_000
  await plant({ threadId: "text", messageId: "one", created: minutes(5) })
  await plant({ threadId: "expired", messageId: "two", created: Date.now() - collectable - 1000 })
  await plant({ threadId: "foreign", messageId: "three", keyId: "another" })
  await plant({ threadId: "busy", messageId: "four" })
  const image: ImageJob = { id: "image", threadId: "image", parentId: "question", messageId: "five", keyId: session.accountId, created: minutes(1), meta: { prompt: "云", model: "m" } }
  await set(prefixFor(session.accountId) + "relay:image:image", image, chatStore)
  void navigator.locks.request("nwafu:reply:four:main", () => new Promise(() => {}))
  expect(await pendingThreads(session)).toEqual(["image", "text"])
})

// 工作模式的检查点，按中断时的样子写入。
const checkpoint = (state: Partial<TaskState>, content: object[] = []) => store([{ parentId: "question", message: {
  id: "answer", role: "assistant", createdAt: new Date(0), status: { type: "incomplete", reason: "other" }, metadata: { custom: { mode: "work" } },
  content: [{ type: "data", name: "task", data: {
    id: "task", threadId: "thread", messageId: "answer", parentId: "question", account: session.accountId, phase: "interrupted", ended: 5, started: 1,
    uncertain: ["model"], steps: [], calls: [], agents: [], inFlight: 0, requests: 1,
    events: [{ kind: "start", at: 1 }, { kind: "request", at: 2 }, { kind: "end", at: 5, text: "调用结果待核对。" }], ...state,
  } }, ...content],
} }])
const task = async () => {
  const message = (await answer())!
  return { message, state: (message.content[0] as unknown as { data: TaskState }).data }
}
const taskRequest = (agentId?: string) => ({ task: { rounds: 1, final: false, before: async () => ({}), execute: async () => [], review: async () => false,
  hostedSearch: () => false, received() {}, clearIdleTimer() {} }, reply: { parentId: "question", messageId: "answer", agentId, prepare: async () => {} } })

test("工作任务取回最终答复且条件都满足时标为完成", async () => {
  await checkpoint({ steps: [{ id: "s", title: "核对", phase: "completed" }] }, [{ type: "text", text: "报" }])
  backend.answer(call => say(call, ["报告完成"]))
  await leave(taskRequest())
  start(session)
  await finished()
  const { message, state } = await task()
  expect(message).toMatchObject({ status: { type: "complete" }, content: [{ name: "task" }, { type: "text", text: "报告完成" }] })
  expect(state).toMatchObject({ phase: "completed" })
  expect(state.uncertain).toBeUndefined()
  expect(state.events.filter(e => e.kind === "end")).toHaveLength(1)
})

test("步骤没做完或模型要求调用工具时保持中断，不再要求核对模型请求", async () => {
  for (const reply of [(call: Call) => say(call, ["先说结论"]), (call: Call) => callTool(call, "update_plan", {})]) {
    await checkpoint({ steps: [{ id: "s", title: "核对", phase: "interrupted" }], uncertain: ["model", "wait_agent", "run_code"] })
    backend.answer(reply)
    await leave(taskRequest())
    start(session)
    await finished()
    const { message, state } = await task()
    expect(message.status).toEqual({ type: "incomplete", reason: "other" })
    expect(state).toMatchObject({ phase: "interrupted", uncertain: ["run_code"] })
    stops.pop()!()
  }
})

test("取不回时保留检查点和待核对的模型请求，显示原因", async () => {
  await checkpoint({}, [{ type: "text", text: "开头" }])
  backend.answer(call => call.res.writeHead(500, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"渠道故障\"}}"))
  await leave(taskRequest())
  start(session)
  await finished()
  const { message, state } = await task()
  expect(message).toMatchObject({ content: [{ name: "task" }, { text: "开头" }], status: { reason: "error", error: { statusCode: 500 } } })
  expect(state).toMatchObject({ phase: "interrupted", uncertain: ["model"] })
})

test("子任务的结论写回并标为完成，全部取回后才去掉待核对的模型请求", async () => {
  const agent = (id: string) => ({ id, callId: "c" + id, task: id, inputs: [], sourceIds: [], phase: "interrupted" as const, created: 1, ended: 5, answer: "", sources: [], calls: [], error: "子任务已中断。" })
  await checkpoint({ agents: [agent("A1"), agent("A2")] })
  backend.answer(async call => {
    if (call.body.includes("第二个")) return callTool(call, "count_text", { text: "字" })
    await say(call, ["结论一"])
  })
  await leave(taskRequest("A1"))
  await leave({ ...taskRequest("A2"), messages: [{ role: "user", content: "第二个" }] })
  expect(await records()).toHaveLength(2)
  start(session)
  await finished()
  const { state } = await task()
  expect(state.agents).toMatchObject([{ phase: "completed", answer: "结论一" }, { phase: "interrupted" }])
  expect(state.agents[0].error).toBeUndefined()
  expect(state).toMatchObject({ phase: "interrupted", uncertain: [] })
})

test("其他标签页正在恢复这个任务时不改检查点", async () => {
  await checkpoint({})
  backend.answer(call => say(call, ["答复"]))
  await leave(taskRequest())
  let release!: () => void
  void navigator.locks.request("nwafu:task:task", () => new Promise<void>(done => { release = done }))
  start(session)
  await vi.waitFor(() => expect(locks.held.has("nwafu:reply:answer:main")).toBe(false))
  await new Promise(done => setTimeout(done, 30))
  expect((await task()).state.phase).toBe("interrupted")
  expect(await records()).toHaveLength(1)
  release()
  window.dispatchEvent(new Event("online"))
  await finished()
  expect((await task()).state.phase).toBe("completed")
})

test("没打开的会话取回后按规则提醒", async () => {
  const stop = startAttention(session.accountId)
  await store()
  backend.answer(call => say(call, ["回答"]))
  await leave()
  start(session)
  await finished()
  await vi.waitFor(() => expect(localStorage.getItem(prefixFor(session.accountId) + "unread")).toBe("{\"thread\":\"done\"}"))
  stop()
})
