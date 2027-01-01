// 在有 Docker 的机器上检查刚构建的镜像：用 v0.4.0 的 Compose 文件和 .env 原样升级，再换成新文件，确认暂存的回答不丢、不重复请求。
// 用法：node scripts/check-image.mjs 镜像名。需要能拉取 v0.4.0 镜像，并且仓库里有 v0.4.0 标签。
import { execFileSync } from "node:child_process"
import { strict as assert } from "node:assert"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const image = process.argv[2]
if (!image) throw new Error("请写明镜像名。")
const root = resolve(import.meta.dirname, "..")
const folder = join(root, "test-results/image-check")
const site = "http://127.0.0.1:3900"
const key = "sk-image-check"
const run = (command, ...args) => execFileSync(command, args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim()
const compose = (...args) => run("docker", "compose", "-p", "image-check", ...args)
const container = () => compose("ps", "-q", "new-chat")
const done = text => console.log("通过：" + text)

// 模拟 New API。请求体里的 parts 决定分几段、隔多久回答。
const asked = new Map()
const upstream = createServer(async (req, res) => {
  let body = ""
  for await (const part of req) body += part
  if (!req.headers.authorization) return res.writeHead(401, { "content-type": "application/json" }).end("{}")
  const { name, parts, gap } = JSON.parse(body)
  asked.set(name, (asked.get(name) ?? 0) + 1)
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (let i = 0; i < parts; i++) {
    res.write(event(name, i))
    await sleep(gap)
  }
  res.end()
})
const event = (name, i) => `data: {"type":"response.output_text.delta","delta":"${name}第${i}段"}\n\n`
const whole = (name, parts) => Array.from({ length: parts }, (_, i) => event(name, i)).join("")

async function ready(expected) {
  for (let i = 0; i < 60; i++) {
    const health = run("docker", "inspect", "-f", "{{.State.Health.Status}}", container())
    const config = await fetch(site + "/config.json").then(r => r.json()).catch(() => undefined)
    if (health === "healthy" && config && expected(config)) return config
    await sleep(1000)
  }
  console.error(compose("logs", "--tail", "50"))
  throw new Error("容器没有按预期启动。")
}
function settings(changes) {
  let env = readFileSync(join(folder, ".env"), "utf8")
  for (const [name, value] of Object.entries(changes)) {
    assert.match(env, new RegExp("^" + name + "=", "m"), name)
    env = env.replace(new RegExp("^" + name + "=.*$", "m"), name + "=" + value)
  }
  writeFileSync(join(folder, ".env"), env)
}
async function submit(name, parts, gap) {
  const url = `${site}/backend/jobs/${crypto.randomUUID()}`
  const response = await fetch(url + "?kind=responses", {
    method: "PUT", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name, parts, gap }),
  })
  assert.equal(response.status, 202)
  return url
}
async function collect(url) {
  let text = ""
  for (let i = 0; i < 40; i++) {
    const response = await fetch(url + "?from=" + Buffer.byteLength(text), { headers: { authorization: "Bearer " + key } })
    const state = response.headers.get("x-job-state")
    assert.notEqual(state, "none", await response.clone().text())
    text += await response.text()
    if (state === "done") return text
  }
  throw new Error("没有取完。")
}

rmSync(folder, { recursive: true, force: true })
mkdirSync(folder, { recursive: true })
await new Promise(ok => upstream.listen(0, "0.0.0.0", ok))
try {
  const bridge = run("docker", "network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}")
  const old = name => run("git", "-C", root, "show", "v0.4.0:" + name) + "\n"
  writeFileSync(join(folder, "docker-compose.yml"), old("docker-compose.yml"))
  writeFileSync(join(folder, ".env"), old(".env.example"))
  settings({
    NEW_CHAT_IMAGE: "ag471782517/new-chat:v0.4.0", NEW_CHAT_PORT: 3900, CHAT_SITE_NAME: "升级检查",
    CHAT_API_BASE: "https://api.example.com", RELAY_UPSTREAM: `http://${bridge}:${upstream.address().port}`,
  })
  compose("up", "-d")
  assert.equal((await ready(config => config.imageRelay)).siteName, "升级检查")
  const policy = (await fetch(site)).headers.get("content-security-policy")
  done("v0.4.0 正常启动")

  // 只换镜像，其他一个字不改。
  settings({ NEW_CHAT_IMAGE: image })
  compose("up", "-d")
  const config = await ready(value => value.backend)
  assert.equal(config.siteName, "升级检查")
  assert.equal("imageRelay" in config, false)
  const page = await fetch(site)
  // 0.5.2 起允许浏览器直接连接用户自己的网盘，connect-src 只多一个 https:。
  assert.equal(page.headers.get("content-security-policy"), policy.replace(/connect-src [^;]*/, "$& https:"))
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(await page.text())[1]
  const packed = await fetch(site + script, { headers: { "accept-encoding": "br" } })
  assert.equal(packed.headers.get("content-encoding"), "br")
  assert.equal((await fetch(site + "/pyodide/pyodide.asm.wasm")).headers.get("content-type"), "application/wasm")
  assert.equal(await collect(await submit("旧文件", 3, 100)), whole("旧文件", 3))
  done("v0.4.0 的 Compose 文件和 .env 原样升级")

  writeFileSync(join(folder, "docker-compose.yml"), readFileSync(join(root, "docker-compose.yml")))
  compose("up", "-d")
  await ready(value => value.backend)
  const url = await submit("重建", 3, 100)
  await sleep(1500)
  compose("up", "-d", "--force-recreate")
  await ready(value => value.backend)
  assert.equal(await collect(url), whole("重建", 3))
  done("换成新的 Compose 文件，重建容器后仍能取回")

  const cut = await submit("中断", 60, 500)
  await sleep(1500)
  compose("restart")
  await ready(value => value.backend)
  const text = await collect(cut)
  assert.ok(text.startsWith(event("中断", 0)) && text.includes('"restarted"'), text)
  assert.deepEqual([...asked.values()], [1, 1, 1])
  done("生成中重启保留已收到的内容，全程没有重复请求")

  assert.equal(run("docker", "exec", container(), "id", "-u"), "1000")
  const logs = compose("logs")
  assert.ok(!logs.includes(key) && !logs.includes("第0段"))
  done("以普通用户运行，日志没有密钥和内容")

  // 用一个公开的 HTTPS 服务确认镜像里的系统证书可用，不带密钥。
  run("docker", "run", "-d", "--rm", "--name", "image-check-https", "-p", "127.0.0.1:3901:3000", "-e", "API_UPSTREAM=https://registry.npmjs.org", image)
  let state
  for (let i = 0; i < 20 && state !== "ok"; i++) {
    await sleep(500)
    state = (await fetch("http://127.0.0.1:3901/backend/health").then(r => r.json()).catch(() => ({}))).upstream
  }
  assert.equal(state, "ok")
  done("能用 HTTPS 访问上游")
  console.log(run("docker", "stats", "--no-stream", "--format", "内存 {{.MemUsage}}", container()))
  console.log("镜像 " + (Number(run("docker", "image", "inspect", "-f", "{{.Size}}", image)) / 1e6).toFixed(0) + " MB")
} finally {
  upstream.close()
  upstream.closeAllConnections()
  for (const clean of [() => compose("down", "-v"), () => run("docker", "rm", "-f", "image-check-https")]) {
    try { clean() } catch { /* 没有启动过 */ }
  }
  rmSync(folder, { recursive: true, force: true })
}
