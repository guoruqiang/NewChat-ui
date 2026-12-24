import { createServer, request, type Server, type ServerResponse } from "node:http"
import { randomBytes, randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { createRelay, serveWithRelay } from "../../../scripts/image-relay"
import { timing, relayReady, collectRelay, dropRelay, requestViaRelay, submitRelay } from "./relay"

const listen = (server: Server) => new Promise<string>(done => server.listen(0, "127.0.0.1", () => done("http://127.0.0.1:" + (server.address() as { port: number }).port)))
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
const picture = randomBytes(3 * 1024 * 1024)
const real = globalThis.fetch
let upstream = "", relay = "", calls: { url?: string; headers: Record<string, unknown>; body: Buffer }[] = [], delay = 200, status = 200, aborted = 0
let offline = 0
let script: ((res: ServerResponse) => Promise<void>) | undefined
const servers: Server[] = []
async function open(server: Server) { servers.push(server); return listen(server) }
const options = { wait: 100, timeout: 900, keep: 700, check: 300, recheck: 300, body: 5 * 1024 * 1024, total: 9 * 1024 * 1024, perKey: 3 }
let current: ReturnType<typeof createRelay>
async function fresh(extra = {}) { const made = current = createRelay(upstream + "/prefix/", { ...options, ...extra }); return open(createServer((req, res) => { if (!made.handle(req, res)) res.writeHead(418).end() })) }
beforeAll(async () => {
  upstream = await open(createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (req.url === "/prefix/v1/models") return res.writeHead(401, { "content-type": "application/json" }).end("{}")
    if (script) {
      calls.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) })
      res.writeHead(200, { "content-type": "text/event-stream" })
      return script(res)
    }
    calls.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) })
    res.on("close", () => { if (!res.writableFinished) aborted++ })
    await wait(delay)
    if (!res.destroyed) res.writeHead(status, { "content-type": "application/json" }).end(status === 204 ? undefined : picture)
  }))
})
beforeEach(async () => {
  Object.assign(timing, { stall: 40_000, period: 300_000, patience: 1_200_000 })
  relay = await fresh(); calls = []; delay = 200; status = 200; offline = 0; aborted = 0; script = undefined
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => offline-- > 0 ? Promise.reject(new TypeError("Failed to fetch")) : real(relay + url, init))
})
afterAll(() => { servers.forEach(server => { server.closeAllConnections(); server.close() }) })
const raw = (method: string, path: string, key = "Bearer k1", body?: BodyInit) => real(relay + "/relay/" + path, { method, headers: { authorization: key }, body })
const signal = () => new AbortController().signal
async function collect(id: string) {
  const response = await collectRelay(id, "Bearer k1", signal())
  if (typeof response === "string") throw new Error(response)
  return response
}
const path = "/v1/images/generations"
const job = (id: string, abort = signal()) => ({ id, path, authorization: "Bearer k1", contentType: "application/json", body: "{\"prompt\":\"画\"}", signal: abort })

test("取回、只请求一次、确认后删除", async () => {
  const id = randomUUID()
  expect(await submitRelay(job(id))).toBe(true)
  expect(await submitRelay(job(id))).toBe(true)
  const response = await collect(id)
  expect(response.status).toBe(200)
  expect(Buffer.from(await response.arrayBuffer()).equals(picture)).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ url: "/prefix" + path, headers: { authorization: "Bearer k1", "content-type": "application/json", "x-forwarded-for": expect.stringContaining("127.0.0.1") } })
  expect(calls[0].body.toString()).toBe("{\"prompt\":\"画\"}")
  expect((await raw("GET", id)).headers.get("x-relay")).toBe("done")
  await dropRelay(id, "Bearer k1")
  expect(await collectRelay(id, "Bearer k1", signal())).toBe("none")
})
test("断线重试后仍能取回", async () => {
  relay = await fresh({ keep: 5000 })
  const id = randomUUID()
  expect(await submitRelay(job(id))).toBe(true)
  offline = 1
  expect((await collect(id)).status).toBe(200)
  expect(calls).toHaveLength(1)
})
test("外层代理报 5xx 时用原编号确认，静态站点没有中继时改为直连", async () => {
  relay = await fresh({ keep: 5000 })
  const id = randomUUID()
  let first = true
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await real(relay + url, init)
    if (!first) return response
    first = false
    return new Response("<html>", { status: 504 })
  })
  expect((await requestViaRelay(job(id)))?.status).toBe(200)
  expect(calls).toHaveLength(1)
  for (const status of [200, 404, 405, 413]) {
    vi.stubGlobal("fetch", async () => new Response("<html>", { status }))
    expect(await relayReady(signal())).toBe(false)
  }
})
test("隔太久不再用原编号重新提交，避免过期后重复扣费", async () => {
  timing.period = 500
  const id = randomUUID()
  let lost = true
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await real(relay + url, init)
    if (!lost) return response
    lost = false
    throw new TypeError("Failed to fetch")
  })
  await expect(submitRelay(job(id))).rejects.toThrow("Failed to fetch")
  await wait(300)
  expect(calls).toHaveLength(1)
})
test("换密钥取不到也删不掉", async () => {
  const id = randomUUID()
  await raw("POST", id + path, "Bearer k1", "{}")
  for (const method of ["GET", "DELETE", "POST"]) expect((await raw(method, id + (method === "POST" ? path : ""), "Bearer k2")).status).toBe(404)
  expect((await collect(id)).status).toBe(200)
})
test("错误状态原样返回", async () => {
  const id = randomUUID(); status = 429
  await raw("POST", id + path, "Bearer k1", "{}")
  expect((await collect(id)).status).toBe(429)
})
test("生成超时返回 504，没人取到期删除", async () => {
  const id = randomUUID(); delay = 3000
  await raw("POST", id + path, "Bearer k1", "{}")
  const response = await collect(id)
  expect(response.status).toBe(504)
  expect(await response.text()).toContain("超过 10 分钟")
  await wait(options.keep + 100)
  expect((await raw("GET", id)).headers.get("x-relay")).toBe("none")
})
test("停止时中断上游请求", async () => {
  const id = randomUUID(); delay = 800
  await raw("POST", id + path, "Bearer k1", "{}"); await wait(100)
  expect((await raw("DELETE", id)).status).toBe(204); await wait(100)
  expect(aborted).toBe(1)
})
test("过大、数量和内存上限都明确拒绝，不请求上游，占用能释放", async () => {
  const id = randomUUID()
  const large = await raw("POST", id + path, "Bearer k1", Buffer.alloc(6 * 1024 * 1024))
  expect([large.status, large.headers.get("x-relay")]).toEqual([413, "refused"])
  expect(calls).toHaveLength(0)
  for (let round = 0; round < 4; round++) {
    const ids = [randomUUID(), randomUUID()]
    for (const one of ids) expect((await raw("POST", one + path, "Bearer k1", "{}")).status).toBe(202)
    for (const one of ids) { expect((await collect(one)).status).toBe(200); await dropRelay(one, "Bearer k1") }
  }
  delay = 600
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  for (const one of ids) await raw("POST", one + path, "Bearer k1", "{}")
  expect(await submitRelay(job(randomUUID()))).toBe(false)
  expect((await raw("POST", randomUUID() + path, "Bearer k3", "{}")).status).toBe(202)
  await wait(delay + options.keep + 300)
  expect(current.usage()).toEqual({ jobs: 0, bytes: 0 })
})
test("上传途中取消或断开，不请求上游，占用归零", async () => {
  for (const way of ["DELETE", "断开"]) {
    const id = randomUUID()
    const { hostname, port } = new URL(relay)
    const upload = request({ hostname, port, method: "POST", path: "/relay/" + id + path, headers: { authorization: "Bearer k1", "content-length": 2_000_000 } })
    upload.on("error", () => {})
    upload.write(Buffer.alloc(500_000)); await wait(80)
    expect(current.usage()).toEqual({ jobs: 1, bytes: 500_000 })
    if (way === "DELETE") { await raw("DELETE", id); upload.end(Buffer.alloc(1_500_000)) } else upload.destroy()
    await wait(80)
    expect(current.usage()).toEqual({ jobs: 0, bytes: 0 })
  }
  expect(calls).toHaveLength(0)
})
test("任务总数有上限，空响应也能取回", async () => {
  relay = await fresh({ jobs: 1 }); status = 204
  const id = randomUUID()
  expect(await submitRelay(job(id))).toBe(true)
  expect((await raw("POST", randomUUID() + path, "Bearer k2", "{}")).headers.get("x-relay")).toBe("refused")
  expect((await collect(id)).status).toBe(204)
})
test("只接受两条图像路径和合法编号", async () => {
  const id = randomUUID()
  for (const bad of [id + "/v1/chat/completions", id + "/v1/images/generations/../../models", "x" + path, id + path + "?a=1"])
    expect((await raw("POST", bad, "Bearer k1", "{}")).status).toBe(404)
  expect((await real(relay + "/relay/" + id + path, { method: "POST", body: "{}" })).status).toBe(404)
  expect((await real(relay + "/relayed")).status).toBe(418)
  expect(calls).toHaveLength(0)
})
test("上游地址不可用时拒绝接收，由浏览器直连，恢复后重新接收", async () => {
  // 依次为：没有服务、静态站点（容器里的 localhost 就是自己）、始终不回答。
  const page = await open(createServer((_req, res) => res.writeHead(404, { "content-type": "text/html" }).end("<html>")))
  const silent = await open(createServer(() => {}))
  for (const address of ["http://127.0.0.1:1", page, silent]) {
    const made = createRelay(address, options)
    relay = await open(createServer((req, res) => { made.handle(req, res) }))
    expect(await requestViaRelay({ ...job(randomUUID()), body: new Blob([Buffer.alloc(3_000_000)]) })).toBeUndefined()
    expect(made.usage()).toEqual({ jobs: 0, bytes: 0 })
  }
  let ready = false
  const late = await open(createServer((req, res) => { req.resume(); res.writeHead(200, { "content-type": ready ? "application/json" : "text/html" }).end("{}") }))
  const made = createRelay(late, options)
  relay = await open(createServer((req, res) => { made.handle(req, res) }))
  expect(await requestViaRelay(job(randomUUID()))).toBeUndefined()
  ready = true
  await wait(options.recheck + 100)
  expect((await requestViaRelay(job(randomUUID())))?.status).toBe(200)
})
test("确认可用后上游才断开：没连上时直连，连上后中断则报错", async () => {
  const flaky = createServer((req, res) => {
    if (req.method === "GET") return res.writeHead(200, { "content-type": "application/json" }).end("{}")
    req.socket.destroy()
  })
  const address = await open(flaky)
  const made = createRelay(address, options)
  relay = await open(createServer((req, res) => { made.handle(req, res) }))
  expect((await requestViaRelay(job(randomUUID())))?.status).toBe(502)
  flaky.closeAllConnections()
  await new Promise(done => flaky.close(done))
  expect(await requestViaRelay(job(randomUUID()))).toBeUndefined()
})
test("其余地址转给静态服务，用户停止时立即结束等待", async () => {
  const site = await open(createServer((req, res) => res.writeHead(200, { "x-path": req.url }).end("page")))
  const front = serveWithRelay(upstream + "/prefix", site, 0, options) as Server
  servers.push(front); await new Promise(done => front.once("listening", done))
  const root = "http://127.0.0.1:" + (front.address() as { port: number }).port
  const page = await real(root + "/config.json?x=1")
  expect([page.status, page.headers.get("x-path"), await page.text()]).toEqual([200, "/config.json?x=1", "page"])
  relay = root
  const id = randomUUID(), controller = new AbortController(); delay = 800
  await raw("POST", id + path, "Bearer k1", "{}")
  setTimeout(() => controller.abort(), 50)
  await expect(collectRelay(id, "Bearer k1", controller.signal)).rejects.toMatchObject({ name: "AbortError" })
})
test("连接失效时自动换新连接，持续断线到时限才报错", async () => {
  relay = await fresh({ keep: 5000 }); timing.stall = 400
  const id = randomUUID()
  await raw("POST", id + path, "Bearer k1", "{}")
  // 第一次始终没有响应，第二次传到一半停住。
  const silent = await open(createServer(() => {}))
  const half = await open(createServer((_req, res) => { res.writeHead(200, { "x-relay": "done", "x-relay-status": "200", "content-length": 9 }); res.write("half") }))
  let turn = 0
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => real([silent, half][turn++] ?? relay + url, init))
  const response = await collect(id)
  expect(Buffer.from(await response.arrayBuffer()).equals(picture)).toBe(true)
  expect([turn, calls.length]).toEqual([3, 1])
  timing.patience = 500
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch") })
  await expect(collectRelay(id, "Bearer k1", signal())).rejects.toThrow("Failed to fetch")
})
test("提交结果不明时先查询再决定，停止时取消上游", async () => {
  relay = await fresh({ keep: 15_000 })
  let sent = 0
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await real(relay + url, init)
    if (init.method !== "POST" || sent++ > 3) return response
    throw new TypeError("Failed to fetch")
  })
  const id = randomUUID()
  expect((await requestViaRelay(job(id)))?.status).toBe(200)
  expect([calls.length, sent]).toEqual([1, 1])
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => real(relay + url, init))
  delay = 800
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 100)
  await expect(requestViaRelay(job(randomUUID(), controller.signal))).rejects.toMatchObject({ name: "AbortError" })
  await wait(150)
  expect(aborted).toBe(1)
  vi.stubGlobal("fetch", async () => new Response("<html>", { status: 200 }))
  await expect(requestViaRelay(job(randomUUID()))).rejects.toThrow("渠道可能已计费")
}, 20_000)
test("切换账号或任务到时限时保留图片，之后仍能取回", async () => {
  relay = await fresh({ keep: 5000 })
  delay = 400
  for (const reason of [Object.assign(new Error("detach"), { name: "AbortError", detach: true }), new Error("任务到时限")]) {
    const id = randomUUID()
    const controller = new AbortController()
    setTimeout(() => controller.abort(reason), 150)
    await expect(requestViaRelay(job(id, controller.signal))).rejects.toBe(reason)
    expect((await (await collect(id)).arrayBuffer()).byteLength).toBe(picture.length)
  }
  expect([calls.length, aborted]).toEqual([2, 0])
})
test("事件流边画边返回，断线从原位置接着取，刷新后从头取", async () => {
  relay = await fresh({ keep: 5000, timeout: 5000 })
  const events = ["一", "二", "完成"].map((name, i) => "event: e" + i + "\r\ndata: " + JSON.stringify({ name, b64_json: "A".repeat(200_000) }) + (i === 1 ? "\r\n\r\n" : "\n\n"))
  script = async res => {
    res.write(events[0]); await wait(300)
    // 分隔符和中文都跨包。
    const bytes = Buffer.from(events[1])
    res.write(bytes.subarray(0, 25)); await wait(30)
    res.write(bytes.subarray(25, -2)); await wait(150)
    res.write(bytes.subarray(-2)); await wait(300)
    res.end(events[2])
  }
  const id = randomUUID()
  const urls: string[] = []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    urls.push(url)
    // 收到第一段之后断线一次。
    return urls.length === 3 ? Promise.reject(new TypeError("Failed to fetch")) : real(relay + url, init)
  })
  const response = (await requestViaRelay(job(id)))!
  expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/event-stream"])
  const reader = response.body!.getReader()
  const first = await reader.read()
  expect(Buffer.from(first.value!).toString()).toBe(events[0])
  expect(calls).toHaveLength(1)
  let text = Buffer.from(first.value!).toString()
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    const piece = Buffer.from(part.value).toString()
    expect(piece.startsWith("event: ")).toBe(true)
    text += piece
  }
  expect(text).toBe(events.join(""))
  expect(urls[2]).toBe(urls[3])
  expect(await (await collect(id)).text()).toBe(events.join(""))
  expect(calls).toHaveLength(1)
  await dropRelay(id, "Bearer k1")
  expect(current.usage()).toEqual({ jobs: 0, bytes: 0 })
})
test("事件流中途断开时补一条错误，去掉不完整的事件", async () => {
  relay = await fresh({ keep: 5000 })
  script = async res => { res.write("data: {\"ok\":1}\n\ndata: {\"half"); await wait(100); res.destroy() }
  const id = randomUUID()
  const text = await (await requestViaRelay(job(id)))!.text()
  expect(text.split("\n\n").filter(Boolean)).toEqual(["data: {\"ok\":1}", expect.stringContaining("响应中断")])
  expect(current.usage()).toEqual({ jobs: 1, bytes: Buffer.byteLength(text) })
})
test("事件流途中停止，中断上游并释放占用", async () => {
  let closed = false
  script = async res => { res.on("close", () => { closed = !res.writableFinished }); res.write("data: 1\n\n") }
  const controller = new AbortController()
  const response = (await requestViaRelay(job(randomUUID(), controller.signal)))!
  const reader = response.body!.getReader()
  await reader.read()
  setTimeout(() => controller.abort(), 50)
  await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" })
  await wait(100)
  expect([closed, current.usage()]).toEqual([true, { jobs: 0, bytes: 0 }])
})

test.each(["restart", "header"])("提交后 %s 也只发送一次，不允许自动直连补发", async failure => {
  const id = randomUUID()
  let posts = 0
  expect(await relayReady(signal())).toBe(true)
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error")
    const response = await real(relay + url, init)
    if (init.method !== "POST") return response
    posts++
    if (failure === "header") return new Response(null, { status: 202 })
    relay = await fresh()
    throw new TypeError("no receipt")
  })
  if (failure === "restart") await expect(requestViaRelay(job(id))).rejects.toThrow("渠道可能已计费")
  else expect((await requestViaRelay(job(id)))?.status).toBe(200)
  expect(posts).toBe(1)
  expect(calls).toHaveLength(1)
})

test("外层代理限制请求体而回 413 时，中继没有收到，改为直连", async () => {
  const methods: string[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    methods.push(init.method ?? "GET")
    return new Response("<h1>413 Request Entity Too Large</h1>", { status: 413, headers: { "content-type": "text/html" } })
  })
  expect(await requestViaRelay(job(randomUUID()))).toBeUndefined()
  expect(methods).toEqual(["POST"])
})

test("下载静态文件中途断开时，释放到静态服务的连接", async () => {
  let closed = false
  const site = await open(createServer((_req, res) => {
    res.once("close", () => { closed = true })
    res.writeHead(200)
    const fill = () => { while (!res.destroyed && res.write(Buffer.alloc(64 * 1024))); }
    res.on("drain", fill)
    fill()
  }))
  const front = serveWithRelay(upstream, site, 0, options) as Server
  servers.push(front)
  await new Promise(done => front.once("listening", done))
  const { port } = front.address() as { port: number }
  await new Promise<void>(done => {
    const download = request({ host: "127.0.0.1", port, path: "/big.wasm", agent: false }, res => {
      res.once("data", () => { download.destroy(); done() })
    })
    download.on("error", () => {})
    download.end()
  })
  await expect.poll(() => closed, { timeout: 2000 }).toBe(true)
})
