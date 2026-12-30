import { get, keys } from "idb-keyval"
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { configureSite } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { readUsage } from "@/features/usage/store"
import { say, startBackend, callTool, type Backend, type Call } from "@/test/backend"
import { login } from "@/test/chat"
import { installLocks } from "@/test/locks"
import { testConfig } from "@/test/site"
import { timing } from "./api/backend"
import { apiClient } from "./api/client"
import { listReplies, type ReplyJob } from "./reply-jobs"
import { chatStore, clearChatStorage, prefixFor, settledReplies, storage } from "./storage"
import type { ChatDelta, ChatRequest, Session } from "./types"

let backend: Backend
let session: Session
let locks: ReturnType<typeof installLocks>
let paths: string[]
let count = 0
beforeAll(async () => { backend = await startBackend(call => say(call, ["你好"])) })
afterAll(() => backend.close())
beforeEach(async () => {
  Object.assign(timing, { stall: 40_000, patience: 60 * 60_000, retry: 5, unknown: 50 })
  configureSite({ ...testConfig, backend: true }, location.origin)
  locks = installLocks()
  session = await login("sk-reply-" + ++count)
  paths = []
  backend.answer(call => say(call, ["你好"]))
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    paths.push(init.method ?? "GET")
    return backend.fetch(path, init)
  })
})
afterEach(() => {
  locks.remove()
  settledReplies.clear()
  configureSite(testConfig, location.origin)
})

const controller = () => new AbortController()
const request = (values: Partial<ChatRequest> = {}): ChatRequest => ({
  model: "test", signal: controller().signal, messages: [{ role: "user", content: "问" }], threadId: "thread",
  reply: { parentId: "question", messageId: "answer" }, enabledTools: [], ...values,
})
const records = () => listReplies(session.accountId)
async function run(options: ChatRequest, each?: (delta: ChatDelta) => unknown) {
  let text = ""
  for await (const delta of apiClient.streamChat(options)) {
    text += delta.text ?? ""
    await each?.(delta)
  }
  return text
}
const save = (custom = {}) => storage.setItem(prefixFor(session.accountId) + "messages:thread", JSON.stringify({ headId: "answer", messages: [
  { parentId: null, message: { id: "question", role: "user", content: [] } },
  { parentId: "question", message: { id: "answer", role: "assistant", content: [{ type: "text", text: "你好" }], metadata: { custom } } },
] }))
const exists = async (id: string) =>
  (await backend.fetch("/backend/jobs/" + id, { headers: { authorization: "Bearer " + session.apiKey } })).headers.get("x-job-state")

test("先写待取记录再提交，读完计一次用量，写进历史后才删除两边的副本", async () => {
  const seen: (ReplyJob | undefined)[] = []
  backend.answer(async call => {
    seen.push((await records())[0])
    await say(call, ["你", "好"])
  })
  const accepted = vi.fn()
  const custom = { mode: "chat" }
  expect(await run(request({ reply: { parentId: "question", messageId: "answer", custom, accepted } }))).toBe("你好")
  expect(accepted).toHaveBeenCalledOnce()
  expect(seen).toMatchObject([{ threadId: "thread", parentId: "question", messageId: "answer", keyId: session.accountId,
    model: "test", protocol: "responses", custom }])
  const [record] = await records()
  expect(record).toMatchObject({ id: seen[0]!.id, settled: true })
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, input: 3, output: 5 }])
  expect(locks.held.size).toBe(0)

  // 生成中的存档不算写进历史。
  await save({ replyDraft: true })
  expect(await records()).toHaveLength(1)
  expect(await exists(record.id)).toBe("done")
  await save()
  expect(await records()).toEqual([])
  await vi.waitFor(async () => expect(await exists(record.id)).toBe("none"))
  expect(backend.calls).toHaveLength(1)
  // 密钥、提问不进记录。
  expect(JSON.stringify(seen)).not.toMatch(/sk-reply|问/)
})

test("两种协议多轮调用工具时每轮换新编号，只留最近一轮，并带上之前的内容", async () => {
  for (const protocol of ["responses", "chat"] as const) {
    const ids: string[] = []
    const befores: unknown[] = []
    const answer = async (call: Call) => {
      const list = await records()
      expect(list).toHaveLength(1)
      ids.push(list[0].id)
      befores.push(list[0].before)
      if (ids.length === 1) return callTool(call, "count_text", { text: "四个汉字" })
      await say(call, ["结果"])
    }
    backend.answer(answer)
    const saved = { reasoning: "", text: "前文", extra: [], sources: [] }
    const prepare = vi.fn(async () => ids.length ? saved : undefined)
    await run(request({ protocol, enabledTools: ["count_text"], reply: { parentId: "question", messageId: protocol, prepare } }))
    expect(new Set(ids).size).toBe(2)
    expect(befores).toEqual([undefined, saved])
    expect(prepare).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => expect(await exists(ids[0])).toBe("none"))
    expect(await exists(ids[1])).toBe("done")
    expect(backend.calls[1].body).toContain("共 4 个字符")
    await clearChatStorage(session.accountId)
    expect(await exists(ids[1])).toBe("none")
  }
})

test("用户停止时立即删除记录并断开上游，只计一次请求", async () => {
  backend.answer(call => call.res.writeHead(200, { "content-type": "text/event-stream" })
    .write("data: {\"type\":\"response.output_text.delta\",\"delta\":\"开头\"}\n\n"))
  const stop = controller()
  expect(await run(request({ signal: stop.signal }), () => stop.abort())).toBe("开头")
  expect(await records()).toEqual([])
  await vi.waitFor(() => expect(backend.calls[0].closed).toBe(true))
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, output: 0 }])
  expect(locks.held.size).toBe(0)
})

test("换账号或离开页面时保留记录和后端的内容，不计用量", async () => {
  backend.answer(call => call.res.writeHead(200, { "content-type": "text/event-stream" })
    .write("data: {\"type\":\"response.output_text.delta\",\"delta\":\"开头\"}\n\n"))
  const leave = controller()
  await run(request({ signal: leave.signal }), () => leave.abort(Object.assign(new DOMException("离开", "AbortError"), { detach: true })))
  const [record] = await records()
  expect(record.settled).toBeUndefined()
  expect(await exists(record.id)).toBe("partial")
  expect(backend.calls[0].closed).toBe(false)
  expect(await readUsage(session.accountId)).toEqual([])
  expect(locks.held.size).toBe(0)

  // 先换账号，界面随后才中止请求。
  const late = controller()
  await run(request({ signal: late.signal, reply: { parentId: "question", messageId: "second" } }), async () => {
    await login("sk-reply-other")
    late.abort()
  })
  expect(await records()).toHaveLength(2)
  expect(paths).not.toContain("DELETE")
})

test("后端没有受理时显示原因，不留记录也不计用量", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { message: "正在处理的请求太多，请稍后重试。" } }, { status: 503, headers: { "x-job-state": "none" } }))
  await expect(run(request())).rejects.toMatchObject({ status: 503, message: "正在处理的请求太多，请稍后重试。" })
  expect(await records()).toEqual([])
  expect(await readUsage(session.accountId)).toEqual([])
})

test("查不到编号时删除记录并计一次，一直连不上时保留记录", async () => {
  const offline = async () => { throw new TypeError("Failed to fetch") }
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => init.method === "PUT" ? offline() : backend.fetch(path, init))
  await expect(run(request())).rejects.toThrow("无法取回回答，渠道可能已计费。")
  expect(await records()).toEqual([])
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1 }])

  timing.patience = 30
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => init.method === "PUT" ? backend.fetch(path, init) : offline())
  await expect(run(request())).rejects.toMatchObject({ kind: "network" })
  expect(await records()).toHaveLength(1)
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1 }])
})

test("上游报错算作已读完，说明原样显示，401 让登录失效", async () => {
  backend.answer(call => call.res.writeHead(500, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"渠道故障\"}}"))
  await expect(run(request())).rejects.toMatchObject({ status: 500, message: "渠道故障" })
  expect(await records()).toMatchObject([{ settled: true }])
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1 }])
  await clearChatStorage(session.accountId)

  backend.answer(call => call.res.writeHead(401, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"密钥无效\"}}"))
  await expect(run(request())).rejects.toMatchObject({ kind: "auth" })
  expect(authStore.getSession()).toBeNull()
  // 已经得到明确结果，重新登录后不再取回。
  expect(await records()).toMatchObject([{ settled: true }])
})

test("记录写不进本机或没有 Web Locks 时照常回答", async () => {
  const put = IDBObjectStore.prototype.put
  const blocked = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, value, key) {
    if (value?.messageId) throw new DOMException("full", "QuotaExceededError")
    return put.call(this, value, key)
  })
  expect(await run(request())).toBe("你好")
  blocked.mockRestore()
  locks.remove()
  expect(await run(request())).toBe("你好")
  expect(await records()).toEqual([])
  expect(await readUsage(session.accountId)).toMatchObject([{ requests: 2, input: 6 }])
})

test("临时聊天和自填地址不留记录，前者只转发，后者直连", async () => {
  const seen: string[] = []
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    seen.push(path)
    return backend.fetch(path.replace("https://custom.example.test", "/backend/api"), init)
  })
  expect(await run(request({ threadId: undefined }))).toBe("你好")
  session.apiBase = "https://custom.example.test"
  expect(await run(request())).toBe("你好")
  expect(seen).toEqual(["/backend/api/v1/responses", "https://custom.example.test/v1/responses"])
  expect((await keys<string>(chatStore)).filter(key => key.includes(":reply-job:") && key.includes(session.accountId))).toEqual([])
})

test("删除会话时停止生成并清理记录", async () => {
  backend.answer(call => call.res.writeHead(200, { "content-type": "text/event-stream" })
    .write("data: {\"type\":\"response.output_text.delta\",\"delta\":\"开头\"}\n\n"))
  const key = prefixFor(session.accountId) + "messages:thread"
  await run(request(), () => { void storage.removeItem(key) })
  await vi.waitFor(() => expect(backend.calls[0].closed).toBe(true))
  expect(await records()).toEqual([])
  expect(await get(key, chatStore)).toBeUndefined()
})
