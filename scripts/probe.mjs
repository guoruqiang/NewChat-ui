// 只供手动验收。脚本不加入 npm 脚本、开发服务器或任何自动化测试。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { registerHooks } from "node:module"
import { isDeepStrictEqual } from "node:util"
import { readDevConfig } from "./dev-config.ts"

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
let imageModel, svgModel

function configure() {
  process.chdir(root)
  const { overrides, apiKey } = readDevConfig(root)
  base = typeof overrides.apiBase === "string" ? overrides.apiBase.trim() : ""
  imageModel = String(overrides.imageModel || "gpt-image-2.6-flare").trim()
  svgModel = String(overrides.svgModel || "").trim()
  key = apiKey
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
    .replace(/https?(?::(?:\\*\/){2}|%(?:25)*3a(?:%(?:25)*2f){2})[^\s<>"']+/gi, "[网址已隐藏]")
    .replace(/\b(?:bearer|basic)\s+\S+/gi, "sk-***")
    .replace(/(?:api[-_ ]?key|token|authorization|password|signature|secret|credential|cookie)["']?\s*[:=]\s*["']?[^\s"',;}]+/gi, "sk-***")
    .replace(/sk-[\x21-\x7e]+/gi, "sk-***")
}

function save(name, data) {
  // 只存验收所需的字段，不落盘密文、图片、签名 URL、请求头或原始日志。
  const json = JSON.stringify(data, (field, value) => {
    if (/^(encrypted_|b64_json|url$|headers?$|signature|authorization|api_?key|password|access_token|cookie)/i.test(field)) {
      return "[已隐藏]"
    }
    if (typeof value !== "string") return value
    if (value.length > 5000) return "[内容省略，" + value.length + " 字符]"
    // 说明中也可能内嵌整段请求头、图片或密文。只保留它们之前的说明。
    return clean(value).replace(/\b(?:data:image\/|(?:headers|encrypted_\w+|b64_json)["']?\s*[:=])[\s\S]*/i, "[已隐藏]")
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
  if (action !== "retest" && action !== "svg" && (number > 31 || entries.some(entry => entry.id.startsWith("T.")))) throw new Error()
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
  const summary = { status: response.status, stream }
  let data
  if (stream) {
    try {
      for await (const event of readEvents(new Response(raw).body)) events.push(event)
    } catch {
      summary.failed = "未收到完整的可解析响应"
    }
  } else {
    try {
      data = JSON.parse(raw)
    } catch {
      summary.failed = "非 JSON 响应"
      // 网关可能只返回一行错误说明。损坏的 JSON、HTML 和原始头部不写进记录。
      const plain = raw.trim()
      const badJson = /^(?:[{"]|\[(?![\p{L}\p{N}_.-]+\][\s:：]))/u.test(plain)
      const html = /<(?:!|\/|(?:html|head|body|title|script|style|h[1-6]|p|div|table|img|a|iframe|br|span|pre)\b|[a-z][\w-]*\s+[^>]*>)/i
      const header = /[\r\n]|^(?:authorization|cookie|[a-z]+-[\w-]+)\s*:/i.test(plain)
      if (response.status >= 400 && plain && !badJson && !html.test(plain) && !header) {
        summary.error = { message: clean(plain).slice(0, 500) }
      }
      return { summary }
    }
  }
  // 客户端收到首个 completed 后就结束。保留全部事件供核对，尾帧只检查拒绝和停发信号。
  const end = events.findIndex(event => event.type === "response.completed")
  const visible = end < 0 ? events : events.slice(0, end + 1)
  const final = events[end]
  if (stream) data = final ? final.response : visible.findLast(e => e.response && e.type !== "response.usage")?.response
  const first = Array.isArray(data?.data) ? data.data[0] : data?.data
  const image = endpoint.startsWith("images/") && typeof first === "object" ? first : undefined
  const wrapped = !stream && typeof data?.response === "object" ? data.response : undefined
  const output = (Array.isArray(data?.output) && data.output.length ? data.output :
    visible.filter(e => e.type === "response.output_item.done").map(e => e.item)).filter(Boolean)
  const stopCode = code => /^(?:insufficient_(?:user_)?quota|pre_consume_token_quota_failed|quota_exceeded|duplicate_request_blocked)$/.test(code)

  // 仅摘录错误字段。逐项优先采用显式 error，再用同一失败帧各层的字段补缺。
  function details(parts, explicit = true) {
    const nested = parts.flatMap(part => {
      const errors = []
      for (let error = part?.error; error && errors.length < 8; error = error.error) errors.unshift(error)
      return errors
    })
    const fields = [...nested, ...parts]
    const text = value => typeof value === "string" && value.trim()
    const codes = fields.map(p => p?.code).filter(v => text(v) || Number.isFinite(v))
    const messages = fields.map(p => typeof p === "string" ? p : p?.message).filter(text)
    const code = codes.find(stopCode) ?? codes.find(v => !/^(ok|0|200|success)$/i.test(v)) ?? (explicit ? codes[0] : undefined)
    const message = messages.find(v => !/^(ok|success|成功)[。.!！]?$/i.test(v.trim())) ?? (explicit ? messages[0] : undefined)
    const type = nested.map(p => p?.type).find(text)
    if (code !== undefined || message) return {
      code: typeof code === "string" ? clean(code) : code,
      message: message && clean(message), type: type && clean(type),
    }
  }
  function rejected(part) {
    return !!part?.error || part?.success === false || stopCode(part?.code) ||
      ["failed", "incomplete", "cancelled", "canceled"].includes(part?.status) ||
      /(?:^|\.)(?:error|failed|incomplete|cancelled|canceled)$/.test(part?.type)
  }
  const limit = part => stopCode(part?.code) || part?.code === "context_length_exceeded"
  const searchItem = item => endpoint === "responses" && item?.type === "web_search_call"
  const searchEvent = event => endpoint === "responses" && typeof event.type === "string" &&
    (event.type.startsWith("response.web_search_call.") || event.type.startsWith("response.output_item.") && searchItem(event.item))
  let rejectedFrame = false
  for (const [index, event] of events.entries()) {
    // 单个搜索失败要和整轮拒绝分开检查。即使搜索随后有结果，也不能忽略 response 自身的错误。
    const parts = index < visible.length && searchEvent(event) ? [event.response] : [event.item, event.response, event]
    if (parts.some(rejected)) {
      rejectedFrame = true
      const error = details(parts)
      if (!summary.error || stopCode(error?.code)) summary.error = error
    }
  }
  const failedItem = output.find(item => stopCode(item?.code)) ?? output.find(item => !searchItem(item) && rejected(item))
  const reasons = [failedItem, image, wrapped, data, final]
  const failed = rejectedFrame || response.status >= 400 || reasons.some(rejected)
  if (failed) {
    const error = details(reasons)
    if (!summary.error || stopCode(error?.code)) summary.error = error ?? {}
  }

  let usable = false
  if (endpoint === "models" && Array.isArray(data?.data)) {
    usable = true
    summary.models = data.data.filter(Boolean).map(model => ({
      id: model.id, supported_endpoint_types: model.supported_endpoint_types ?? null,
    }))
  }
  if (endpoint === "responses") {
    const partsOf = item => item?.type === "message" && Array.isArray(item.content) ? item.content.filter(Boolean) : []
    const refsOf = part => Array.isArray(part?.annotations) ? part.annotations.filter(Boolean) : []
    const parts = output.flatMap(partsOf)
    const annotations = parts.flatMap(refsOf)
    const partial = visible.flatMap(e => [e.annotation, ...refsOf(e.part), ...partsOf(e.item).flatMap(refsOf)])
    const links = [...annotations, ...partial].filter(a => a?.type === "url_citation")
      .map(a => sourceLink(a.url)?.url).filter(Boolean)
    const content = parts.filter(part => part.type !== "refusal").map(part => part.text ?? "").join("")
    const text = content.trim() ? content :
      visible.filter(e => e.type === "response.output_text.delta").map(e => e.delta).join("")
    const searches = []
    const ids = new Map()
    function record(item, event, index) {
      const ref = item?.id ?? event?.item_id
      const id = typeof ref === "string" && ref.trim() || undefined
      if (id && Number.isSafeInteger(index) && index >= 0) {
        ids.set(index, ids.has(index) && ids.get(index) !== id ? null : id)
      }
      const state = item?.status ?? event?.status ?? event?.type?.split(".").at(-1)
      const error = rejected(item) || rejected(event) ? details([item, event]) ?? {} : undefined
      searches.push({ id, index, completed: state === "completed", error })
    }
    for (const e of visible) if (searchEvent(e)) record(e.item, e, e.output_index)
    if (Array.isArray(data?.output)) {
      data.output.forEach((item, i) => { if (searchItem(item)) record(item, undefined, i) })
    }
    for (const call of searches) call.id ??= ids.get(call.index)
    const failures = searches.filter(call => call.error)
    const failedIds = new Set(failures.map(call => call.id))
    const linked = failures.every(call => !!call.id)
    // 没有失败时沿用 B3。出现失败时，单靠进度或同一编号后来的完成事件不能推翻失败。
    const webSearch = !failures.length ? searches.length > 0 :
      linked && searches.some(call => call.completed && call.id && !failedIds.has(call.id))
    if (failures.length) {
      summary.searchFailures = failures.map(call => call.error)
      const blocked = summary.searchFailures.find(error => stopCode(error.code))
      if (blocked) summary.error = blocked
      if (!linked || !webSearch && !links.length) summary.error ??= failures[0].error
    }
    usable = !!text.trim() || parts.some(part => part.refusal) ||
      output.some(item => ["function_call", "web_search_call"].includes(item.type))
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
      webSearch,
      finalOutputPresent: Array.isArray(data?.output),
      text: clean(text).slice(0, 200), textLength: text.length, hasText: !!text.trim(),
    })
  }
  if (endpoint === "chat/completions") {
    const choices = (stream ? events : [data]).flatMap(e => Array.isArray(e?.choices) ? e.choices : []).filter(Boolean)
    usable = choices.length > 0
    const messages = choices.map(c => c.delta ?? c.message)
    summary.finish = choices.findLast(c => c.finish_reason)?.finish_reason
    summary.tools = messages.flatMap(m => m?.tool_calls ?? []).map(call => ({
      index: call.index, name: call.function?.name, arguments: call.function?.arguments,
    }))
    summary.textLength = messages.map(m => m?.content).join("").length
  }
  if (endpoint === "alpha/search") {
    usable = typeof data?.output === "string" && !!data.output.trim()
    summary.outputLength = data?.output?.length
    summary.results = data?.results?.length
    summary.firstFields = data?.results?.[0] && Object.keys(data.results[0])
    summary.encrypted = !!data?.encrypted_output
  }
  if (endpoint.startsWith("images/")) {
    usable = !!(image?.b64_json || image?.url)
    summary.count = data?.data?.length
    summary.base64 = data?.data?.[0]?.b64_json?.length
    summary.remote = !!data?.data?.[0]?.url
  }
  // 缺少可用结果时，渠道可能仅给出平铺 code/message。忽略正常响应的元数据与用量帧。
  if (!summary.error && !usable) {
    const denied = events.find(e => limit(e) || limit(e.response))
    const usageOnly = (data?.usage || final?.usage) && data?.output === undefined && data?.data === undefined
    if (denied) summary.error = details([denied.response, denied])
    else if (limit(data) || (!stream || final) && !usageOnly) summary.error = details(reasons, false)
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
      signal: AbortSignal.timeout(action === "svg" ? 600_000 : 180_000),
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
  if (action === "svg") {
    const data = result.data?.data?.[0]?.b64_json
    const svg = typeof data === "string" && /^\s*<(svg\b|\?xml\b)/.test(Buffer.from(data, "base64").toString("utf8", 0, 256))
    console.log(clean(id), status ?? "未收到状态码", svg ? "SVG" : "没有 SVG", clean(result.summary.error?.message ?? "").slice(0, 300))
  } else console.log(prefix, clean(id), status ?? "未收到状态码", result.summary.error ? "含错误" : "")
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
  const client = existsSync(join(dir, report)) && read(report)
  const expected = label === "ordinary" ? 37 : label === "follow1" ? 42 : undefined
  if (!client?.passed || expected === undefined) return {}
  // 只恢复经客户端实际确认的数字。旧基线记录没有该字段，只接受与期望相同的短答。
  const legacy = phase === "P." && client.answerNumber === undefined && read(prefix + "-response.json").text?.trim()
  return client.answerNumber === expected || legacy === String(expected) ? { text: String(expected) } : {}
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
  if (report.passed && (label === "ordinary" || label === "follow1")) report.answerNumber = Number(text.trim())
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
    report.passed = !result.summary.error && !report.activity && result.summary.count === 1 &&
      (editSource ? b > r && b > g : r > b && r > g)
  } catch (error) {
    if (!result) throw error
    report.clientError = error.message
  }
  save(result.prefix + "-client.json", report)
  console.log(result.prefix, report.passed ? "通过" : "未通过")
  return report.passed ? image : undefined
}

function matchFollowUpPdf(text, code, report) {
  // 按白名单分隔三项，整项比较，避免把负数、小数、百分数或更长的文末码判为正确。
  const fields = text.trim().replace(/。$/u, "").split(/[\s,，、;；|]+/u)
    .map(value => value.replace(/^(\*{1,2}|_{1,2}|~{2}|\x60{1,3})(.+)\1$/u, "$2"))
  const codes = fields.filter(value => value.startsWith("LEAF-"))
  report.historyMatched = fields.length - codes.length === 2 && fields[0] === "37" && fields[1] === "42"
  report.pdfCodeMatched = codes.length === 1 && fields.at(-1) === code
  return fields.length === 3 && report.historyMatched && report.pdfCodeMatched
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
        (text, _summary, report) => matchFollowUpPdf(text, pdf.code, report))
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
    !!text && summary.hasText && !report.activities?.length && (summary.webSearch || summary.validCitationUrls > 0 && report.sources > 0)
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

// SVG 验收限两次。只在内存清理和栅格化，不下载临时链接。
async function checkSvg() {
  const { JSDOM } = await import("jsdom")
  const { createCanvas, loadImage } = await import("@napi-rs/canvas")
  const { window } = new JSDOM()
  Object.assign(globalThis, { DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer })
  const { svgData } = await import("../src/lib/svg.ts")
  const spec = { model: imageModel, quality: "low", output_format: "svg" }
  const first = await send("S.generate", "images/generations", { ...spec, prompt: "白底蓝色圆形图标", n: 1,
    ...svgModel && { svg: { model: svgModel } } })
  const svg = first.data?.data?.[0]?.b64_json
  if (!svg || first.summary.error) return
  const safe = svgData(svg, key)
  const bitmap = await loadImage(Buffer.from(safe.split(",")[1], "base64"))
  const canvas = createCanvas(1024, 1024)
  canvas.getContext("2d").drawImage(bitmap, 0, 0, 1024, 1024)
  const body = new FormData()
  for (const [name, value] of Object.entries(spec)) body.append(name, value)
  if (svgModel) body.append("svg[model]", svgModel)
  body.append("prompt", "把圆形改为绿色")
  body.append("image", new Blob([canvas.toBuffer("image/png")], { type: "image/png" }), "icon.png")
  await send("S.edit", "images/edits", body)
}

async function main() {
  if (action === "status") {
    const count = ledger().length
    return console.log("全任务已登记", count, "/ 40，剩余", 40 - count)
  }
  if (action === "pdf-check") return console.log("已离线校验 PDF 页数和各页内容", (await pdfFixture()).pages)
  if (!["models", "matrix", "tools", "protocol", "baseline", "retest", "svg"].includes(action)) {
    return console.log("node scripts/probe.mjs models | matrix | tools | protocol | baseline | retest | svg | status | pdf-check")
  }
  if (!configure()) return
  if (action === "svg") return checkSvg()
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
