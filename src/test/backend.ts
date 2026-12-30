/// <reference types="node" />
// 启动编译好的真实后端和一个模拟的 New API，单元测试和浏览器测试共用。
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

export type Call = { path: string; headers: IncomingHttpHeaders; body: string; raw: Buffer; res: ServerResponse; closed: boolean }
export type Backend = Awaited<ReturnType<typeof startBackend>>

const fetchServer = globalThis.fetch
const root = resolve("test-results")
const program = resolve("server/target/debug/newchat-server")

/** config 是公开配置，web 是网页目录。answer 决定模拟的 New API 怎么回答对话、生图和搜索。 */
export async function startBackend(answer: (call: Call) => unknown, options: { config?: object; web?: string; env?: Record<string, string> } = {}) {
  if (!existsSync(program)) throw new Error("没有找到后端程序，请先运行 npm run check:server。")
  const calls: Call[] = []
  const upstream = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    if (req.url === "/v1/models" && !req.headers.authorization) return res.writeHead(401, { "content-type": "application/json" }).end("{}")
    const raw = Buffer.concat(parts)
    const call: Call = { path: req.url!, headers: req.headers, raw, body: raw.toString("utf8"), res, closed: false }
    res.on("close", () => { if (!res.writableFinished) call.closed = true })
    calls.push(call)
    await handler(call)
  })
  let handler = answer
  upstream.listen(0, "127.0.0.1")
  const probe = createServer().listen(0, "127.0.0.1")
  await Promise.all([upstream, probe].map(server => new Promise(ready => server.once("listening", ready))))
  const port = (probe.address() as AddressInfo).port
  await new Promise(done => probe.close(done))

  mkdirSync(root, { recursive: true })
  const folder = mkdtempSync(join(root, "backend-"))
  writeFileSync(join(folder, "config.json"), JSON.stringify(options.config ?? {}))
  const url = "http://127.0.0.1:" + port
  let logs = ""
  let child: ReturnType<typeof spawn>
  async function start() {
    child = spawn(program, { cwd: folder, stdio: ["ignore", "pipe", "pipe"], env: {
      CONFIG_FILE: join(folder, "config.json"), DATA_DIR: join(folder, "data"), WEB_DIR: options.web ? resolve(options.web) : folder,
      PORT: String(port), API_UPSTREAM: "http://127.0.0.1:" + (upstream.address() as AddressInfo).port, ...options.env,
    } })
    for (const output of [child.stdout, child.stderr]) output?.on("data", data => { logs += data })
    for (let i = 0; i < 300; i++) {
      const health = await fetchServer(url + "/backend/health").then(r => r.json(), () => undefined)
      if (health?.upstream === "ok") return
      await sleep(20)
    }
    throw new Error("后端没有启动。\n" + logs)
  }
  async function stop(signal: "SIGTERM" | "SIGKILL" = "SIGKILL") {
    if (child.exitCode !== null || child.signalCode) return
    const exited = new Promise(done => child.once("exit", done))
    child.kill(signal)
    await exited
  }
  await start()
  return {
    url, calls,
    database: join(folder, "data/newchat.db"),
    get logs() { return logs },
    /** 换一种回答方式，并清空已记录的请求。 */
    answer(next: typeof answer) { handler = next; calls.length = 0 },
    /** 测试里的页面地址是 localhost，把本站路径交给后端。 */
    fetch: (path: string, init?: RequestInit) => fetchServer(url + path, init),
    async restart(signal?: "SIGTERM" | "SIGKILL") { await stop(signal); await start() },
    async close() {
      upstream.closeAllConnections()
      upstream.close()
      await stop()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

export const event = (value: object) => "data: " + JSON.stringify(value) + "\n\n"
/** 按两种协议回答一段文字。gap 是每段间隔的毫秒数。 */
export async function say(call: Call, parts: string[], gap = 0) {
  const responses = call.path === "/v1/responses"
  call.res.writeHead(200, { "content-type": "text/event-stream" })
  for (const text of parts) {
    if (gap) await sleep(gap)
    if (call.closed) return
    call.res.write(event(responses ? { type: "response.output_text.delta", delta: text } : { choices: [{ delta: { content: text } }] }))
  }
  const usage = responses ? { input_tokens: 3, output_tokens: 5 } : { prompt_tokens: 3, completion_tokens: 5 }
  call.res.end(event(responses ? { type: "response.completed", response: { usage } } : { choices: [{ delta: {}, finish_reason: "stop" }], usage }) +
    (responses ? "" : "data: [DONE]\n\n"))
}
/** 要求调用工具。 */
export function callTool(call: Call, name: string, args: object, id = "call-1") {
  const raw = JSON.stringify(args)
  const body = call.path === "/v1/responses"
    ? { output: [{ type: "function_call", id: "fc-" + id, call_id: id, name, arguments: raw, status: "completed" }], usage: { input_tokens: 2, output_tokens: 1 } }
    : { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id, type: "function", function: { name, arguments: raw } }] } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 } }
  call.res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
}
