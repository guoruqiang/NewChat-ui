// 只供手动验收。脚本不加入 npm 脚本、开发服务器或任何自动化测试。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { registerHooks } from "node:module"
import { isDeepStrictEqual } from "node:util"

const root = fileURLToPath(new URL("../", import.meta.url))
const dir = join(root, "test-results", "probe")
const action = process.argv[2]
const mainModel = "gpt-6.3-astra"
const otherModel = "gpt-6.2-astra"
const question = "23+14？只答数字。"
const nativeFetch = globalThis.fetch
// 本地模块均不许自行联网，尤其不能跟随图像服务返回的下载地址。
globalThis.fetch = async () => { throw new Error("禁止直接下载") }
// Node 24 原生载入项目 TS，用相同的请求对象和流解析，不启动 Vite 或读取其他配置。
const source = new URL("../src/", import.meta.url)
registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(source.href) && (id.startsWith("@/") || id.startsWith("."))) {
      const file = id.startsWith("@/") ? new URL(id.slice(2) + ".ts", source) : new URL(id + ".ts", context.parentURL)
      if (file.href.startsWith(source.href) && existsSync(file)) return { shortCircuit: true, url: file.href }
    }
    return next(id, context)
  },
})
const { readEvents } = await import("../src/lib/api/sse.ts")
const { responseBody, streamResponses } = await import("../src/lib/api/responses.ts")
const { parseCommands, readSearch, searchBody, sourceLink } = await import("../src/lib/api/search.ts")
const { createToolRun, replayCall } = await import("../src/lib/api/tools.ts")
const { responseError } = await import("../src/lib/api/errors.ts")
const endpoints = new Set(["models", "responses", "chat/completions", "alpha/search", "images/generations", "images/edits"])
let key
let base
let halted = false

function configure() {
  process.chdir(root)
  try {
    process.loadEnvFile()
  } catch {
    console.log("未配置探查密钥")
    return false
  }
  base = process.env.CHAT_API_BASE?.trim()
  key = process.env.CHAT_API_KEY?.trim()
  if (!base || !key) {
    console.log("未配置探查密钥")
    return false
  }
  const url = new URL(base)
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.username || url.password || /[\\?#\s]/.test(base) ||
      !(url.protocol === "https:" || local && url.protocol === "http:")) throw new Error()
  base = url.href.replace(/\/+$/, "")
  if (/\/v1$/i.test(base)) throw new Error()
  return true
}

function clean(value) {
  return String(value)
    .replaceAll(key, "sk-***").replaceAll(encodeURIComponent(key), "sk-***")
    .replace(/\bhttps?:\/\/[^\s<>"']+/gi, "[网址已隐藏]")
    .replace(/\b(?:bearer|basic)\s+\S+/gi, "sk-***")
    .replace(/(?:api[-_ ]?key|token|authorization|password|signature|secret|credential|cookie)["']?\s*[:=]\s*["']?[^\s"',;}]+/gi, "sk-***")
    .replace(/sk-[\x21-\x7e]+/gi, "sk-***")
}

function save(name, data) {
  // 只存验收所需的字段，不落盘密文、图片、签名 URL、请求头或原始日志。
  const json = JSON.stringify(data, (field, value) => {
    if (/^(encrypted_|b64_json|url$|signature|authorization|api_?key|password|access_token|cookie)/i.test(field)) {
      return "[已隐藏]"
    }
    if (typeof value !== "string") return value
    if (value.length > 5000) return "[内容省略，" + value.length + " 字符]"
    return clean(value)
  }, 2)
  if (json.includes(key)) throw new Error()
  writeFileSync(join(dir, name), json + "\n", { flag: "wx", flush: true })
}

function read(name) {
  return JSON.parse(readFileSync(join(dir, name), "utf8"))
}

function ledger() {
  if (!existsSync(dir)) return []
  const entries = readdirSync(dir).filter(name => /^\d\d-request\.json$/.test(name)).sort().map(read)
  if (entries.some((entry, i) => entry.number !== i + 1)) throw new Error()
  return entries
}

function reserve(id, endpoint, body) {
  if (halted) throw new Error()
  mkdirSync(dir, { recursive: true })
  const entries = ledger()
  const number = entries.length + 1
  if (!endpoints.has(endpoint) || number > 40 || entries.some(entry => entry.id === id)) throw new Error()
  if (action !== "retest" && (number > 31 || entries.some(entry => entry.id.startsWith("T.")))) throw new Error()
  if (["responses", "chat/completions"].includes(endpoint) && body?.max_output_tokens !== 300) throw new Error()
  if (endpoint === "images/generations" && (body.n !== 1 || body.quality !== "low")) throw new Error()
  const prefix = String(number).padStart(2, "0")
  if (body instanceof FormData) {
    body = Object.fromEntries([...body].map(([k, v]) => [k, typeof v === "string" ? v : { bytes: v.size, type: v.type }]))
  }
  // 独占创建并刷盘后才能发请求。中断、失败、超时都计入预算，不重试。
  save(prefix + "-request.json", {
    number, id, time: new Date().toISOString(), method: body ? "POST" : "GET",
    path: "/v1/" + endpoint, body: body ?? null,
    construction: id === "P5" ? "甲乙丙丁戊己庚辛壬癸 重复 200000 次，合计 2000000 字符" : undefined,
  })
  return prefix
}

async function describe(endpoint, response, raw) {
  const events = []
  const stream = /^data:/m.test(raw)
  let data
  if (stream) {
    for await (const event of readEvents(new Response(raw).body)) events.push(event)
    data = events.at(-1)?.response
  } else {
    try {
      data = JSON.parse(raw)
    } catch {
      return { summary: { failed: "非 JSON 响应", detail: clean(raw).slice(0, 500) } }
    }
  }
  const failed = events.find(e => e.error || e.type === "error" || e.response?.error)
  const error = failed?.error ?? failed?.response?.error ?? failed ?? data?.error
  const summary = {
    status: response.status, stream,
    error: error && { code: error.code, type: error.type, message: error.message ?? String(error) },
  }
  if (endpoint === "models") {
    summary.models = data?.data?.map(model => ({
      id: model.id, supported_endpoint_types: model.supported_endpoint_types ?? null,
    }))
  }
  const output = data?.output?.length && Array.isArray(data.output) ? data.output :
    events.filter(e => e.type === "response.output_item.done").map(e => e.item)
  if (endpoint === "responses") {
    const parts = output.flatMap(item => item.content ?? [])
    const annotations = parts.flatMap(part => part.annotations ?? [])
    const links = [...annotations, ...events.map(e => e.annotation)].filter(a => a?.type === "url_citation")
      .map(a => sourceLink(a.url)?.url).filter(Boolean)
    const text = parts.map(part => part.text ?? "").join("") ||
      events.filter(e => e.type === "response.output_text.delta").map(e => e.delta).join("")
    Object.assign(summary, {
      result: data?.status, incomplete: data?.incomplete_details?.reason,
      events: events.map(e => e.type),
      done: /\[DONE\]/.test(raw),
      items: events.filter(e => e.item).map(e => ({
        event: e.type, index: e.output_index, type: e.item.type, phase: e.item.phase,
      })),
      output: output.map(item => ({
        type: item.type, status: item.status, phase: item.phase, name: item.name,
        arguments: item.arguments, call_id: item.call_id,
      })),
      annotationEvents: events.filter(e => e.annotation).map(e => e.annotation.type),
      annotations: annotations.map(a => a.type),
      validCitationUrls: new Set(links).size,
      webSearch: events.some(e => e.type?.startsWith("response.web_search_call.") || e.item?.type === "web_search_call") ||
        output.some(item => item.type === "web_search_call"),
      finalOutputPresent: Array.isArray(data?.output),
      text: clean(text).slice(0, 200), textLength: text.length,
    })
  }
  if (endpoint === "chat/completions") {
    const choices = (stream ? events : [data]).flatMap(e => e?.choices ?? [])
    const messages = choices.map(c => c.delta ?? c.message)
    summary.finish = choices.findLast(c => c.finish_reason)?.finish_reason
    summary.tools = messages.flatMap(m => m?.tool_calls ?? []).map(call => ({
      index: call.index, name: call.function?.name, arguments: call.function?.arguments,
    }))
    summary.textLength = messages.map(m => m?.content).join("").length
  }
  if (endpoint === "alpha/search") {
    summary.outputLength = data?.output?.length
    summary.results = data?.results?.length
    summary.firstFields = data?.results?.[0] && Object.keys(data.results[0])
    summary.encrypted = !!data?.encrypted_output
  }
  if (endpoint.startsWith("images/")) {
    summary.count = data?.data?.length
    summary.base64 = data?.data?.[0]?.b64_json?.length
    summary.remote = !!data?.data?.[0]?.url
  }
  return { summary, output, data, events }
}

async function send(id, endpoint, body) {
  const headers = { Authorization: "Bearer " + key }
  let payload
  if (body instanceof FormData) payload = body
  else if (body) {
    headers["Content-Type"] = "application/json"
    payload = JSON.stringify(body)
  }
  const prefix = reserve(id, endpoint, body)
  let response
  let result
  try {
    response = await nativeFetch(base + "/v1/" + endpoint, {
      method: body ? "POST" : "GET", headers, body: payload, redirect: "manual",
      signal: AbortSignal.timeout(180_000),
    })
    const raw = await response.text()
    result = await describe(endpoint, response, raw)
    result.response = new Response(raw || null, {
      status: response.status, headers: { "Content-Type": response.headers.get("Content-Type") ?? "" },
    })
  } catch {
    result = { summary: { failed: "未收到完整的可解析响应" } }
  }
  const status = response?.status ?? null
  save(prefix + "-response.json", { status, ...result.summary })
  console.log(prefix, clean(id), status ?? "未收到状态码", result.summary.error ? "含错误" : "")
  if (!status || status === 401 || status === 429 || result.summary.failed ||
      /quota|duplicate_request_blocked/.test(result.summary.error?.code)) {
    halted = true
    throw new Error()
  }
  return { prefix, ...result }
}

const user = content => ({ role: "user", content })
const assistant = content => ({ role: "assistant", content })
const options = (model, effort, extra = {}) => ({
  model, effort, messages: [user(question)], signal: new AbortController().signal, enabledTools: [], ...extra,
})
const limited = body => ({ ...body, max_output_tokens: 300 })
const post = (id, body) => send(id, "responses", limited(body))

async function matrix() {
  const models = read("01-response.json").models.filter(m => /^gpt-6/.test(m.id)).map(m => m.id)
  if (!models.includes(mainModel) || !models.includes(otherModel) || models.length !== 9) throw new Error()
  for (const [i, model] of models.entries()) {
    if (model === mainModel || model === otherModel) continue
    for (const temperature of [undefined, 0.7]) {
      const id = "P2." + i + (temperature ? ".temp" : ".plain")
      if (ledger().some(entry => entry.id === id)) continue
      // 相同提问即使更换模型或参数，本次网关也将 60 秒内的第六条视作重复。
      const same = ledger().filter(e => e.body?.input?.[0]?.content === question)
      if (same.length >= 5 && Date.now() - Date.parse(same.at(-5).time) < 61_000) {
        return console.log("已完成一组。请间隔 61 秒再运行 matrix，已发组合会跳过。")
      }
      await post(id, responseBody(options(model, "medium", { temperature })))
    }
  }
}

// 只针对真实返回的函数调用构造下一轮，不拼造调用编号和历史。
async function toolProbe() {
  const prompt = "先告诉我你打算怎么查，再查今天的新闻"
  const input = [user(prompt)]
  const search = options(otherModel, "low", { enabledTools: ["web_search"], messages: [user(prompt)] })
  const settings = [
    ["P3", "low"], ["P6", "medium"], ["P7.third", "high"], ["P7.fourth", "xhigh"],
  ]
  for (const [id, effort] of settings) {
    const opts = { ...search, effort }
    if (id === "P7.third") opts.requiredTools = ["web_search"]
    if (id === "P7.fourth") opts.enabledTools = []
    const { output, summary } = await post(id, { ...responseBody(opts), input })
    if (id === "P7.fourth" || summary.result !== "completed" || summary.error) break
    const calls = output.filter(item => item.type === "function_call")
    if (!calls.length || calls.some(call => !call.call_id || replayCall(call).name !== "web_run")) break
    for (const { id: _id, ...item } of output) {
      if (["message", "reasoning", "web_search_call"].includes(item.type)) input.push(item)
      if (item.type === "function_call") input.push(replayCall(item))
    }
    for (const [index, call] of calls.entries()) {
      let result = "本次探查未执行这次检索，请根据已有信息简答，不能核实请明说，不要编造新闻。"
      if (id === "P3") result = "参数无效。search_query 必须是包含 q 的对象数组。"
      if (id === "P6" && !index) {
        // 只把真实的第二轮检索参数交给独立接口一次，失败也按实回放。
        let parsed
        try { parsed = parseCommands(JSON.parse(call.arguments)) } catch { result = "参数无效。" }
        if (parsed) {
          const body = searchBody({ ...search, searchInput: [{ role: "user", text: prompt }] },
            crypto.randomUUID(), parsed.commands)
          const { response } = await send("alpha", "alpha/search", body)
          try {
            result = (await readSearch(response)).output
          } catch (error) {
            result = response ? "独立搜索失败，HTTP " + response.status + " " + clean(error.message) : "独立搜索未收到响应。"
          }
        }
      }
      input.push({ type: "function_call_output", call_id: call.call_id, output: result })
    }
  }
}

async function protocolProbe() {
  const chat = options(mainModel, undefined, { protocol: "chat", enabledTools: ["calculate"], requiredTools: ["local"] })
  await send("P8", "chat/completions", {
    model: chat.model, messages: [user("用计算器算 21 加 16。")], store: false, stream: true,
    max_output_tokens: 300, max_tokens: 300, ...createToolRun(chat).parameters(),
  })
  const long = "甲乙丙丁戊己庚辛壬癸".repeat(200_000)
  await post("P5", responseBody(options(mainModel, undefined, { messages: [user(long)] })))
}

async function pdfFixture() {
  const { makePdf } = await import("../tests/e2e/fixtures.ts")
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs")
  const code = "LEAF-" + crypto.randomUUID().slice(0, 8).toUpperCase()
  const pages = Array.from({ length: 62 }, (_, i) =>
    i === 61 ? "Page 62. Final code: " + code : "Page " + (i + 1) + ". Field notes on wheat.")
  const data = new Uint8Array(makePdf(...pages))
  const task = getDocument({ data, useWorkerFetch: false, disableFontFace: true, verbosity: 0 })
  try {
    const pdf = await task.promise
    const extracted = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const { items } = await page.getTextContent()
      extracted.push(items.map(item => item.str ?? "").join("").trim())
      page.cleanup()
    }
    if (pdf.numPages !== 62 || extracted.some((text, i) => text !== pages[i])) throw new Error()
    return { code, text: extracted.join("\n\n"), pages: pdf.numPages }
  } finally {
    await task.destroy()
  }
}

const phase = action === "retest" ? "T." : "P."
function previous(label) {
  const reserved = ledger().find(entry => entry.id === phase + label)
  if (!reserved) return
  const prefix = String(reserved.number).padStart(2, "0")
  const report = prefix + "-client.json"
  const passed = existsSync(join(dir, report)) && read(report).passed
  return { text: passed ? read(prefix + "-response.json").text : undefined }
}

async function checkChat(label, opts, expect) {
  const earlier = previous(label)
  if (earlier) return earlier.text
  // 直接走当前分支的协议层。一次验收只放行一个请求，解析或校验失败也不续发。
  const request = responseBody(opts)
  const sent = JSON.parse(JSON.stringify(limited(request)))
  const result = await post(phase + label, request)
  const report = { sources: 0, requestMatched: false }
  let text = ""
  let served = false
  try {
    const replay = async body => {
      if (!result.response || served) throw new Error("没有可用的回放响应")
      served = true
      report.requestMatched = isDeepStrictEqual(sent, JSON.parse(JSON.stringify(limited(body))))
      if (!report.requestMatched) throw new Error("工具循环构造的请求与实发请求不一致。")
      if (!result.response.ok) throw await responseError(result.response)
      return result.response
    }
    for await (const delta of streamResponses(opts, replay)) {
      if (delta.source) report.sources++
      if (delta.text) text += delta.text
      if (delta.activity) (report.activities ??= []).push(delta.activity)
    }
  } catch (error) {
    report.clientError = error.message
  }
  const { summary } = result
  report.textLength = text.length
  report.outputMatched = expect(text.trim(), summary, report)
  report.passed = report.requestMatched && !report.clientError && !summary.error &&
    summary.result === "completed" && report.outputMatched
  save(result.prefix + "-client.json", report)
  console.log(result.prefix, report.passed ? "通过" : "未通过")
  if (report.passed) return text
}

async function checkImage(editSource) {
  const imageModel = "gpt-image-2.6-flare"
  const args = editSource
    ? { image_id: "img1", prompt: "把中心的红色实心圆改成纯蓝色，白色背景、大小和位置保持不变。" }
    : { prompt: "纯白背景，正中央一个大红色实心圆，直径约为边长一半，平面矢量，无文字。", size: "1024x1024", quality: "low" }
  let result
  const call = endpoint => async body => {
    if (result) throw new Error()
    result = await send(phase + (editSource ? "edit" : "generate"), "images/" + endpoint, body)
    return result.response
  }
  let image
  const report = { passed: false }
  try {
    // 固定本地函数参数，真实执行器负责参数检查、图片编号和 requestImage 请求。
    const tools = createToolRun(options(mainModel, undefined, {
      imageModel, enabledTools: ["image_generation"], requiredTools: ["image_generation"],
      editableImages: editSource ? [{ role: "assistant", image: editSource }] : [],
    }), undefined, { generate: call("generations"), edit: call("edits") })
    const name = editSource ? "edit_image" : "generate_image"
    const calls = [{ name, arguments: JSON.stringify(args), call_id: "fixed_" + name }]
    const execution = tools.execute(calls, 1)
    for (;;) {
      const { value, done } = await execution.next()
      if (done) {
        report.functionResults = value
        break
      }
      if (value.image) image = value.image
      if (value.activity) report.activity = value.activity
    }
    tools.finish()
    if (!image) throw new Error("没有本地图像，禁止下载远程地址。")
    // 用 PDF.js 在 Node 下已安装的画布，只解码内存中的图片，核对中心颜色变化。
    const { createCanvas, loadImage } = await import("@napi-rs/canvas")
    const bitmap = await loadImage(Buffer.from(image.split(",")[1], "base64"))
    const ctx = createCanvas(32, 32).getContext("2d")
    ctx.drawImage(bitmap, 0, 0, 32, 32)
    const [r, g, b] = ctx.getImageData(16, 16, 1, 1).data
    report.size = [bitmap.width, bitmap.height]
    report.centerRGB = [r, g, b]
    report.passed = result.summary.count === 1 && (editSource ? b > r && b > g : r > b && r > g)
  } catch (error) {
    if (!result) throw error
    report.clientError = error.message
  }
  save(result.prefix + "-client.json", report)
  console.log(result.prefix, report.passed ? "通过" : "未通过")
  return image
}

async function acceptance() {
  const entries = ledger()
  const prior = entries.filter(entry => entry.id.startsWith(phase)).length
  if (entries.length + 9 - prior > 40 || prior >= 9) throw new Error()
  if (action === "retest" && !entries.some(entry => entry.id === "P.ordinary")) throw new Error()
  const pdf = await pdfFixture()
  const ordinary = model => options(model, "medium", { temperature: 0.7 })
  const expected = text => text === "37"
  const first = await checkChat("ordinary", ordinary(mainModel), expected)
  if (first) {
    const messages = [user(question), assistant(first), user("在刚才那个数上再加 5，只答数字。")]
    const second = await checkChat("follow1", options(mainModel, "high", { messages }), text => text === "42")
    if (second) {
      const ask = "按顺序给出你上两次回答中的数字和附件最后一页的 Final code，只写这三项。"
      messages.push(assistant(second), user(ask + "\n附件 field.pdf\n" + pdf.text))
      await checkChat("follow2Pdf", options(mainModel, "xhigh", { messages }),
        text => /37\D+42/.test(text) && text.includes(pdf.code))
    }
  }
  const web = (model, required = false) => options(model, required ? "low" : "medium", {
    messages: [user(required
      ? "请联网查 W3C 官网最近一条新闻，只写标题、日期并附官方来源。"
      : "请查 NASA 官网最新发布的一条新闻，只写标题、日期并附官方来源。")],
    builtinSearch: true, enabledTools: ["web_search"], requiredTools: required ? ["web_search"] : [],
  })
  // 这里只允许自带搜索。该场景的失败说明由 activity 返回，搜索进度走单独的 searching 字段。
  const searched = (text, summary, report) =>
    !!text && !report.activities?.length && (summary.webSearch || summary.validCitationUrls > 0 && report.sources > 0)
  await checkChat("auto", web(mainModel), searched)
  await checkChat("required", web(mainModel, true), searched)
  await checkChat("other", ordinary(otherModel), expected)
  await checkChat("otherAuto", web(otherModel), searched)
  // 中断后只继续尚未发出的场景。图像不落盘，失去原图时不能为改图再生成一次。
  if (!previous("generate")) {
    const generated = await checkImage()
    if (generated && !previous("edit")) await checkImage(generated)
  }
}

async function main() {
  if (action === "status") {
    const count = ledger().length
    return console.log("全任务已登记", count, "/ 40，剩余", 40 - count)
  }
  if (action === "pdf-check") return console.log("已离线校验 PDF 页数和各页内容", (await pdfFixture()).pages)
  if (!["models", "matrix", "tools", "protocol", "baseline", "retest"].includes(action)) {
    return console.log("node scripts/probe.mjs models | matrix | tools | protocol | baseline | retest | status | pdf-check")
  }
  if (!configure()) return
  if (action === "models") return send("P1", "models")
  if (action === "matrix") return matrix()
  if (action === "tools") return toolProbe()
  if (action === "protocol") return protocolProbe()
  return acceptance()
}

main().catch(() => {
  console.error("探查已停止。请检查配置、请求编号、预算和本地记录。")
  process.exitCode = 1
})
