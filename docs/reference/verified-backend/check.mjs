import { spawn, execFileSync } from "node:child_process"
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
const dir = resolve("run-" + process.pid); mkdirSync(join(dir, "web"), { recursive: true }); writeFileSync(join(dir, "web/index.html"), "<title>page</title>")
const wait = ms => new Promise(r => setTimeout(r, ms))
let calls = 0, closed = 0, mode = { count: 50, gap: 10 }
const text = i => `第${i}段，`, event = i => `data: ${JSON.stringify({ i, text: text(i) })}\n\n`
const whole = n => Array.from({ length: n }, (_, i) => event(i)).join("") + "data: [DONE]\n\n"
const image = Buffer.alloc(12 * 1024 * 1024, 65)
const up = createServer(async (req, res) => {
  for await (const _ of req); calls++
  const { count, gap, cut, big } = mode
  res.on("close", () => { if (!res.writableFinished) closed++ })
  if (big) return res.writeHead(200, { "content-type": "application/json" }).end(image)
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (let i = 0; i < count && !res.destroyed; i++) { res.write(event(i)); await wait(gap); if (cut && i === cut) return res.destroy() }
  res.end("data: [DONE]\n\n")
})
await new Promise(r => up.listen(0, "127.0.0.1", r))
const port = 20000 + process.pid % 20000, base = `http://127.0.0.1:${port}`, db = join(dir, "db.sqlite")
let child
async function start(extra = {}) {
  child = spawn(resolve("target/release/proto"), { env: { UPSTREAM: `http://127.0.0.1:${up.address().port}`, DB: db, WEB: join(dir, "web"), PORT: String(port), ...extra }, stdio: ["ignore", "pipe", "inherit"] })
  await new Promise(r => child.stdout.once("data", r))
}
const stop = signal => new Promise(r => { child.once("exit", r); child.kill(signal) })
const auth = (key = "sk-one") => ({ authorization: "Bearer " + key, "content-type": "application/json" })
const submit = (id, key, kind = "chat") => fetch(`${base}/backend/jobs/${id}?kind=${kind}`, { method: "PUT", headers: auth(key), body: '{"问":1}' })
async function collect(id, { key, cut = 0 } = {}) {
  const parts = []; let got = 0
  for (let gets = 1; ; gets++) {
    const c = new AbortController()
    try {
      const res = await fetch(`${base}/backend/jobs/${id}?from=${got}`, { headers: auth(key), signal: c.signal }), state = res.headers.get("x-job-state")
      if (state === "none") return { state, gets }
      for await (const part of res.body) { parts.push(part); got += part.length; if (cut && got > cut) { cut = 0; c.abort() } }
      if (state === "done") return { state, gets, status: res.headers.get("x-job-status"), body: Buffer.concat(parts) }
    } catch (e) { if (!c.signal.aborted) throw e }
  }
}
const results = []; const check = (name, ok, more = "") => { results.push(ok); console.log(ok ? "通过" : "失败", name, more) }
try {
  await start()
  const rss = () => (Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)])) / 1024).toFixed(1) + " MB"
  console.log("空载内存", rss(), "程序大小", (statSync("target/release/proto").size / 1048576).toFixed(1) + " MB")
  check("静态页面和单页回退", (await (await fetch(base + "/oauth/callback")).text()).includes("page"))
  let id = randomUUID(); check("提交", (await submit(id)).status === 202); check("重复提交不重发", (await submit(id)).status === 202)
  let r = await collect(id); check("50 段内容一致", r.body.equals(Buffer.from(whole(50))), `${r.gets} 次 GET，上游 ${calls} 次`)
  check("错误密钥读不到", (await collect(id, { key: "sk-two" })).state === "none")
  mode = { count: 20, gap: 10 }
  const cuts = await Promise.all([1, 20, 21, 22, 300].map(async cut => { const id = randomUUID(); await submit(id); return (await collect(id, { cut })).body.equals(Buffer.from(whole(20))) }))
  check("五处断线后续取一致", cuts.every(Boolean))
  mode = { count: 20, gap: 10, cut: 5 }; id = randomUUID(); await submit(id); r = await collect(id)
  check("上游中断保留片段并说明", r.body.toString().startsWith(event(0)) && r.body.toString().includes("响应中断"))
  mode = { count: 500, gap: 10 }; id = randomUUID(); await submit(id); await wait(80); const before = closed
  await fetch(`${base}/backend/jobs/${id}`, { method: "DELETE", headers: auth() }); await wait(60)
  check("停止会断开上游", closed === before + 1 && (await collect(id)).state === "none")
  mode = { big: true }; id = randomUUID(); await submit(id, undefined, "image"); let t = performance.now(); r = await collect(id)
  check("12 MB 图片一致", r.body.equals(image), Math.round(performance.now() - t) + " ms，内存 " + rss())
  mode = { count: 20, gap: 5 }; const done = randomUUID(); await submit(done); await collect(done)
  mode = { count: 2000, gap: 10 }; const half = randomUUID(); await submit(half); await wait(400)
  const raw = Buffer.concat([db, db + "-wal"].filter(existsSync).map(f => readFileSync(f)))
  const found = s => raw.includes(Buffer.from(s)); console.log("  短词命中：", ["段", "问"].filter(found).join(" ") || "无", "；库大小", (raw.length / 1048576).toFixed(1) + " MB")
  check("库里没有正文、提问和密钥", !["第1段，", '"text":"', "[DONE]", "sk-one", '{"问"', "AAAAAAAA"].some(found))
  await stop("SIGKILL"); const count = calls; await start()
  check("强杀后已完成的可取", (await collect(done)).body.equals(Buffer.from(whole(20))))
  r = await collect(half); const s = r.body.toString(); check("强杀后未完成的保留片段", s.startsWith(event(0) + event(1)) && s.includes("后端已重启") && calls === count, s.split("\n\n").length - 2 + " 段")
  // 200 路同时输出，每路每秒 30 段，持续 8 秒，全部在线读取。
  mode = { count: 240, gap: 33 }; const ids = Array.from({ length: 200 }, () => randomUUID()); let firsts = [], bad = []
  const cpu = () => execFileSync("ps", ["-o", "time=", "-p", String(child.pid)]).toString().trim(); const c0 = cpu(); t = performance.now()
  const all = await Promise.all(ids.map(async (id, i) => { await wait(i * 4); const s = performance.now(); await submit(id, "sk-" + i); const res = await fetch(`${base}/backend/jobs/${id}?from=0`, { headers: auth("sk-" + i) }); const reader = res.body.getReader(); const first = await reader.read(); firsts.push(performance.now() - s); const parts = [first.value]; for (let p; !(p = await reader.read()).done;) parts.push(p.value); let body = Buffer.concat(parts); if (res.headers.get("x-job-state") !== "done") { const rest = await fetch(`${base}/backend/jobs/${id}?from=${body.length}`, { headers: auth("sk-" + i) }); body = Buffer.concat([body, Buffer.from(await rest.arrayBuffer())]) } const same = body.equals(Buffer.from(whole(240))); if (!same) bad.push(`${res.headers.get("x-job-state")} ${res.headers.get("x-job-status")} 长度 ${body.length}/${Buffer.byteLength(whole(240))} ${body.toString().slice(-120).trim()}`); return same }))
  if (bad.length) console.log("  不一致", bad.length, "路，例如", bad.slice(0, 3))
  firsts.sort((a, b) => a - b)
  check("200 路并发全部一致", all.every(Boolean), `约 ${Math.round(200 * 241 / ((performance.now() - t) / 1000))} 段/秒，首段中位 ${Math.round(firsts[100])} ms、p99 ${Math.round(firsts[198])} ms，内存 ${rss()}，CPU 时间 ${c0} → ${cpu()}`)
  mode = { count: 2000, gap: 10 }; id = randomUUID(); await submit(id); const open = fetch(`${base}/backend/jobs/${id}`, { headers: auth() }).then(r => r.arrayBuffer()).catch(() => {}); await wait(200)
  t = performance.now(); await stop("SIGTERM"); await open; check("有长连接时也能正常退出", performance.now() - t < 2000 && child.exitCode === 0, Math.round(performance.now() - t) + " ms")
} finally { child.kill("SIGKILL"); up.closeAllConnections(); up.close(); rmSync(dir, { recursive: true, force: true }) }
console.log(results.filter(Boolean).length + "/" + results.length); process.exit(results.every(Boolean) ? 0 : 1)
