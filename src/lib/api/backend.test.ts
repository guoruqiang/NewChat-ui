import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { say, startBackend, type Backend } from "@/test/backend"
import { collectJob, dropJob, requestJob, submitJob, timing, type Job } from "./backend"

let backend: Backend
type Send = (path: string, init: RequestInit) => Promise<Response>
beforeAll(async () => { backend = await startBackend(call => say(call, ["你好", "，世界"])) })
afterAll(() => backend.close())
beforeEach(() => {
  Object.assign(timing, { stall: 40_000, patience: 60 * 60_000, retry: 5, unknown: 100 })
  backend.answer(call => say(call, ["你好", "，世界"]))
  vi.stubGlobal("fetch", backend.fetch)
})

const job = (values: Partial<Job> = {}): Job => ({
  id: crypto.randomUUID(), kind: "responses", apiKey: "sk-contract", signal: new AbortController().signal, body: "{\"q\":\"问\"}", ...values,
})
const signal = () => new AbortController().signal
// 按先后替换各次请求的行为，用完后恢复正常。
function through(...steps: ((send: Send, path: string, init: RequestInit) => Promise<Response>)[]) {
  const paths: string[] = []
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    paths.push((init.method ?? "GET") + " " + path.replace(/[\da-f-]{36}/, "编号"))
    const step = steps.shift()
    return step ? step(backend.fetch, path, init) : backend.fetch(path, init)
  })
  return paths
}
const page = (status: number) => async () => new Response("<html>", { status, headers: { "content-type": "text/html" } })
// 收到 size 字节后断线。
const cut = (size: number) => async (send: Send, path: string, init: RequestInit) => {
  const response = await send(path, init)
  const reader = response.body!.getReader()
  let left = size
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!left) {
        void reader.cancel()
        return controller.error(new TypeError("network error"))
      }
      const { value } = await reader.read()
      if (!value) return controller.close()
      const part = value.slice(0, left)
      left -= part.length
      controller.enqueue(part)
    },
  }), response)
}

test("提交并取回，状态、类型和正文与上游一致，只请求一次", async () => {
  const accepted = vi.fn()
  const input = job()
  const response = await requestJob(input, { accepted })
  expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/event-stream"])
  expect(await response.text()).toContain("，世界")
  expect(accepted).toHaveBeenCalledOnce()
  expect(backend.calls).toHaveLength(1)
  expect(backend.calls[0]).toMatchObject({ path: "/v1/responses", body: input.body,
    headers: { authorization: "Bearer sk-contract", "content-type": "application/json" } })
  await dropJob(input.id, input.apiKey)
  expect(await collectJob(input.id, input.apiKey, signal(), { sure: true })).toBeUndefined()
})

test("压缩用的会话编号随提问送到上游，不能替换密钥", async () => {
  await (await requestJob(job({ headers: { "session-id": "s1", Authorization: "Bearer other" } }))).text()
  expect(backend.calls.at(-1)!.headers).toMatchObject({ "session-id": "s1", authorization: "Bearer sk-contract" })
})

test("表单原样送到上游，带上分隔符", async () => {
  backend.answer(call => call.res.writeHead(200, { "content-type": "application/json" }).end("{}"))
  const body = new FormData()
  body.append("prompt", "一棵树")
  body.append("image", new Blob(["图片内容"], { type: "image/png" }), "image.png")
  // jsdom 的表单不能直接交给 Node 的 fetch，换成等价的正文。
  through((send, path, init) => send(path, { ...init, body: "--x\r\n内容\r\n--x--", headers: { ...init.headers, "Content-Type": "multipart/form-data; boundary=x" } }))
  const response = await requestJob(job({ kind: "edit", body }))
  expect(await response.json()).toEqual({})
  expect(backend.calls[0]).toMatchObject({ path: "/v1/images/edits", headers: { "content-type": "multipart/form-data; boundary=x" } })
})

test("上游的错误状态和说明原样交给解析器", async () => {
  backend.answer(call => call.res.writeHead(429, { "content-type": "application/json" }).end("{\"error\":{\"message\":\"太快了\"}}"))
  const response = await requestJob(job())
  expect(response.status).toBe(429)
  expect(await response.json()).toEqual({ error: { message: "太快了" } })
})

test("读到一半断线多次，从断开的字节接着取，内容不重复也不缺", async () => {
  const paths = through((send, path, init) => send(path, init), cut(7), cut(20), page(502), async () => { throw new TypeError("offline") }, cut(1))
  const text = await (await requestJob(job())).text()
  const clean = await (await requestJob(job())).text()
  expect(text).toBe(clean)
  expect(paths.slice(0, 7)).toEqual(["PUT /backend/jobs/编号?kind=responses", "GET /backend/jobs/编号?from=0", "GET /backend/jobs/编号?from=7",
    "GET /backend/jobs/编号?from=27", "GET /backend/jobs/编号?from=27", "GET /backend/jobs/编号?from=27", "GET /backend/jobs/编号?from=28"])
  expect(backend.calls).toHaveLength(2)
})

test("代理把每次读取都攒完才放行时，内容不变，也不多请求上游", async () => {
  backend.answer(call => say(call, ["一", "二", "三", "四"], 20))
  const buffer = async (send: Send, path: string, init: RequestInit) => {
    const response = await send(path, init)
    return new Response(await response.arrayBuffer(), response)
  }
  const paths = through(...Array(20).fill(buffer))
  const text = await (await requestJob(job())).text()
  for (const part of ["一", "二", "三", "四"]) expect(text.split(part)).toHaveLength(2)
  expect(paths.length).toBeLessThanOrEqual(4)
  expect(backend.calls).toHaveLength(1)
})

test("回执丢失或代理报错时只按原编号查询，从不重发", async () => {
  for (const step of [
    async (send: Send, path: string, init: RequestInit) => { await send(path, init); throw new TypeError("Failed to fetch") },
    async (send: Send, path: string, init: RequestInit) => { await send(path, init); return new Response("<html>", { status: 504 }) },
  ]) {
    backend.answer(call => say(call, ["好"]))
    const paths = through(step)
    const accepted = vi.fn()
    expect(await (await requestJob(job(), { accepted })).text()).toContain("好")
    expect(paths.filter(path => path.startsWith("PUT"))).toHaveLength(1)
    expect(accepted).toHaveBeenCalledOnce()
    expect(backend.calls).toHaveLength(1)
  }
})

test("提交时网络中断且后端没有这个编号，等一会儿再报告，不重发", async () => {
  const failed = vi.fn()
  const paths = through(async () => { throw new TypeError("Failed to fetch") })
  await expect(requestJob(job(), { failed })).rejects.toThrow("无法取回回答，渠道可能已计费。")
  expect(failed).toHaveBeenCalledExactlyOnceWith(true)
  expect(paths.filter(path => path.startsWith("PUT"))).toHaveLength(1)
  expect(paths.length).toBeGreaterThan(3)
  expect(backend.calls).toHaveLength(0)
})

test("已受理后代理临时拦下第一次读取时接着取，不当成内容已丢失", async () => {
  for (const status of [200, 403, 404]) {
    const failed = vi.fn()
    through((send, path, init) => send(path, init), page(status))
    expect(await (await requestJob(job(), { failed })).text()).toContain("，世界")
    expect(failed).not.toHaveBeenCalled()
  }
})

test("后端或代理明确没有受理时显示原因，不再查询", async () => {
  const refused = (status: number, message: string) => async () =>
    Response.json({ error: { message, type: "backend_error" } }, { status, headers: { "x-job-state": "none" } })
  for (const [step, message, status] of [
    [refused(503, "正在处理的请求太多，请稍后重试。"), "正在处理的请求太多，请稍后重试。", 503],
    [refused(507, "暂存空间已满。"), "暂存空间已满。", 507],
    [page(413), "反向代理限制了请求大小", 413],
  ] as const) {
    const paths = through(step)
    const failed = vi.fn()
    await expect(requestJob(job(), { failed })).rejects.toMatchObject({ status, message: expect.stringContaining(message) })
    expect(paths).toHaveLength(1)
    expect(failed).not.toHaveBeenCalled()
  }
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  const paths = through()
  await expect(submitJob(job())).rejects.toThrow("网络连接中断")
  expect(paths).toHaveLength(0)
})

test("回答进行到一半时断网，联网后再发出，停止时不发", async () => {
  const offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  const paths = through()
  const sent = submitJob({ ...job(), patient: true })
  const controller = new AbortController()
  const stopped = submitJob({ ...job(), patient: true, signal: controller.signal })
  controller.abort()
  await expect(stopped).rejects.toMatchObject({ name: "AbortError" })
  expect(paths).toHaveLength(0)
  offline.mockReturnValue(true)
  window.dispatchEvent(new Event("online"))
  expect(await sent).toBe(true)
  expect(paths).toHaveLength(1)
})

test("一直没有数据时换新连接接着取，持续断线超过时限才放弃", async () => {
  timing.stall = 60
  const hang = (_send: Send, _path: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
  })
  through((send, path, init) => send(path, init), hang)
  expect(await (await requestJob(job())).text()).toContain("，世界")

  timing.patience = 50
  const failed = vi.fn()
  through((send, path, init) => send(path, init), hang, hang, hang, hang, hang)
  await expect(requestJob(job(), { failed })).rejects.toMatchObject({ kind: "network", message: "连接长时间没有数据。" })
  expect(failed).toHaveBeenCalledExactlyOnceWith(false)
})

test("读取途中内容已被删除时报告无法取回", async () => {
  const input = job()
  const failed = vi.fn()
  through((send, path, init) => send(path, init), cut(5), async (send, path, init) => { await dropJob(input.id, input.apiKey); return send(path, init) })
  const response = await requestJob(input, { failed })
  await expect(response.text()).rejects.toThrow("无法取回回答，渠道可能已计费。")
  expect(failed).toHaveBeenCalledExactlyOnceWith(true)
})

test("停止后立即结束，后端随之断开上游", async () => {
  backend.answer(call => call.res.writeHead(200, { "content-type": "text/event-stream" }).write("data: 1\n\n"))
  const controller = new AbortController()
  const input = job({ signal: controller.signal })
  const reader = (await requestJob(input)).body!.getReader()
  await reader.read()
  const rest = reader.read()
  controller.abort()
  await expect(rest).rejects.toThrow()
  await dropJob(input.id, input.apiKey)
  await vi.waitFor(() => expect(backend.calls[0].closed).toBe(true))
})

test("旧版 HTTP 下同时最多四个读取，前台的先轮到", async () => {
  const waiting: { path: string; done(): void }[] = []
  let active = 0
  let most = 0
  vi.stubGlobal("fetch", (path: string) => new Promise<Response>(resolve => {
    most = Math.max(most, ++active)
    waiting.push({ path, done() {
      active--
      resolve(new Response("x", { headers: { "x-job-state": "done", "x-job-status": "200", "x-job-type": "text/plain" } }))
    } })
  }))
  const read = async (id: string, background: boolean) => (await collectJob(id, "sk", signal(), { sure: true, background }))!.text()
  const all = [...["a", "b", "c", "d", "e"].map(id => read(id, true)), read("front", false)]
  const order: string[] = []
  while (order.length < 6) {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
    const next = waiting.shift()!
    order.push(next.path.split("/")[3].split("?")[0])
    next.done()
  }
  expect(await Promise.all(all)).toEqual(Array(6).fill("x"))
  expect(most).toBe(4)
  expect(order.indexOf("front")).toBeLessThan(order.indexOf("e"))
})

test("断网时没发出的删除在联网后补发一次", async () => {
  const offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  const send = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(new Response(null, { status: 204 }))
  await dropJob("one", "sk-test")
  expect(send).toHaveBeenCalledTimes(1)
  offline.mockReturnValue(true)
  window.dispatchEvent(new Event("online"))
  window.dispatchEvent(new Event("online"))
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]).toMatchObject(["/backend/jobs/one", { method: "DELETE" }])
})
