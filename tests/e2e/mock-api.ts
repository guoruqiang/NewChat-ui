import { readFileSync } from "node:fs"
import { expect, test as base, type BrowserContext, type Page } from "@playwright/test"
import { parseSite } from "../../src/config/site"
import { startBackend } from "../../src/test/backend"
import { testConfig } from "../../src/test/site"

export const site = parseSite(testConfig, testConfig.apiBase)

export const loginLink = (key: string) => `/#key=${key}&url=${encodeURIComponent(site.apiBase)}`
export const home = loginLink("sk-browser-test")
export const reply = "这是模拟回答。"
export const embeddedChat = "https://chat.example.test"
export const oauthBase = "https://auth.example.test/new"
const nginx = readFileSync(new URL("../../deploy/nginx.conf", import.meta.url), "utf8")
const policy = nginx.match(/add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always;/)?.[1]
  ?.replace("connect-src 'self' https:;", `connect-src 'self' ${new URL(site.apiBase).origin} ${new URL(oauthBase).origin} https:;`)
  .replace("frame-src 'self';", `frame-src 'self' ${new URL(oauthBase).origin};`)
  .replace("frame-ancestors 'self';", `frame-ancestors 'self' ${new URL(site.loginUrl).origin};`)
const runner = nginx.split("location = /runner.html {")[1]
const runnerPolicy = runner?.match(/add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always;/)?.[1]
  ?.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${new URL(site.loginUrl).origin}`)
const widget = nginx.split("location = /widget.html {")[1]
const widgetPolicy = widget?.match(/add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always;/)?.[1]
  ?.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${new URL(site.loginUrl).origin}`)
if (!policy || !runnerPolicy || !runner.includes("add_header X-DNS-Prefetch-Control off always;") || !widgetPolicy || !widget.includes("add_header X-DNS-Prefetch-Control off always;")) throw new Error("部署配置缺少内容安全策略。")
const models = [site.defaultModel, "deepseek-chat"].map((id) => ({
  id,
  owned_by: "测试",
  supported_endpoint_types: ["openai"],
}))

export async function mockOAuth(page: Page, baseURL: string, idToken?: string, features?: object) {
  await page.route("**/config.json", (route) => route.fulfill({
    json: { ...testConfig, features, oauthBase, oauthEnabled: true, oauthClientId: "browser-chat" },
  }))
  await page.route(oauthBase + "/oauth2/auth?**", async (route) => {
    const query = new URL(route.request().url()).searchParams
    expect(query.get("client_id")).toBe("browser-chat")
    expect(query.get("scope")).toBe("openid profile email balance:read tokens:read")
    expect(query.get("redirect_uri")).toBe(baseURL + "/oauth/callback")
    const location = baseURL + "/oauth/callback?code=mock-code&state=" + query.get("state")
    await route.fulfill({ status: 302, headers: { location } })
  })
  await page.route(oauthBase + "/oauth2/token", (route) => route.fulfill({
    json: { access_token: "mock-access", token_type: "Bearer", expires_in: 3600, id_token: idToken },
  }))
  await page.route(oauthBase + "/api/v1/oauth/tokens", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer mock-access")
    return route.fulfill({ json: { data: [{ token: "sk-from-oauth" }] } })
  })
}

// 用真实的后端程序取得镜像使用的公开配置和响应头，网页文件仍由预览服务提供。
export async function useContainerPolicy(page: Page, baseURL: string) {
  const server = await startBackend(() => {}, { web: "dist", config: { ...testConfig, features: { unified: false } } })
  const read = async (path: string) => {
    const response = await server.fetch(path)
    return { body: await response.text(), headers: Object.fromEntries(response.headers) }
  }
  const [index, config, widget, runner] = await Promise.all(["/", "/config.json", "/widget.html", "/runner.html"].map(read))
    .finally(() => server.close())
  const policy = index.headers["content-security-policy"]
  expect(policy).toContain("frame-src 'self';")
  expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(policy).toContain("connect-src 'self' " + new URL(site.apiBase).origin)
  expect(JSON.parse(config.body)).toMatchObject(testConfig)
  await page.route(baseURL + "/config.json", route => route.fulfill({ json: { ...JSON.parse(config.body), backend: false } }))
  for (const [path, { headers }] of [["/", index], ["/widget.html", widget], ["/runner.html", runner]] as const) {
    await page.route(baseURL + path, async route => {
      const response = await route.fetch({ maxRedirects: 0 })
      const own = Object.fromEntries(["content-security-policy", "x-dns-prefetch-control"].flatMap(name => headers[name] ? [[name, headers[name]]] : []))
      await route.fulfill({ response, headers: { ...response.headers(), ...own } })
    })
  }
}

export interface MockApi {
  widgetBlocks?: string[]
  reply: string
  requests: string[]
  chats: string[]
}

// 两套测试共用同一条网络规则。新标签页也只放行本机预览，其余请求在浏览器内模拟。
export async function mockContext(context: BrowserContext, baseURL: string, features: Record<string, boolean> = {}, agreed = true) {
  if (agreed) await context.addInitScript(() => {
    try { localStorage.setItem("new-api-chat:terms", "1") } catch { /* 沙箱页面没有本机存储 */ }
  })
  const api: MockApi = { reply, requests: [], chats: [] }
  const errors: string[] = []
  const outside: string[] = []
  context.on("weberror", (error) => errors.push(error.error().message))
  context.on("console", (message) => {
    if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
      // 只有沙箱探测用例显式接收这些指定地址的预期拦截，并逐项核对。其他 CSP 错误仍使测试失败。
      if (api.widgetBlocks && /https:\/\/widget-probe\.example\.test\//.test(message.text())) {
        api.widgetBlocks.push(message.text())
        return
      }
      errors.push(message.text().replace(/data:[^'"]+/g, "data:…").replace(/sk-\S+/g, "［已隐藏］").slice(0, 320))
    }
  })
  await context.route("**/*", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === baseURL || url.origin === embeddedChat) {
      if (url.pathname === "/config.json") return route.fulfill({ json: { ...testConfig, features } })
      api.requests.push(url.pathname)
      if (url.origin === baseURL && req.resourceType() !== "document") return route.continue()
      // 让本地预览与模拟的跨域内嵌页都执行待部署的 CSP。
      const response = await route.fetch({ url: baseURL + url.pathname + url.search, maxRedirects: 0 })
      const relay = url.pathname === "/widget.html" ? widgetPolicy : url.pathname === "/runner.html" ? runnerPolicy : undefined
      return route.fulfill({
        response,
        headers: { ...response.headers(), ...relay
          ? { "content-security-policy": relay, "x-dns-prefetch-control": "off" }
          : { "content-security-policy": policy! } },
      })
    }
    if (url.href.startsWith(site.apiBase + "/") && !url.search) {
      const path = url.href.slice(site.apiBase.length)
      const headers = { "access-control-allow-origin": "*" }
      if (path === "/v1/models") return route.fulfill({ json: { data: models }, headers })
      if (path === "/api/usage/token/") return route.fulfill({ json: { data: {} }, headers })
      if (path === "/v1/responses") {
        api.chats.push(req.postData() ?? "")
        const delta = { type: "response.output_text.delta", delta: api.reply }
        const body = `data: ${JSON.stringify(delta)}\n\ndata: {"type":"response.completed"}\n\n`
        return route.fulfill({ contentType: "text/event-stream", headers, body })
      }
    }
    outside.push(url.origin)
    return route.abort()
  })
  await context.route(site.loginUrl, (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<a href="${baseURL}${home}">用测试账号登录</a>`,
  }))
  return { api, check() {
    expect(errors).toEqual([])
    expect(outside).toEqual([])
  } }
}

export const test = base.extend<{ api: MockApi; features: Record<string, boolean>; agreed: boolean }>({
  features: [{}, { option: true }],
  // 默认已同意用户协议。只有检查协议的用例从头开始。
  agreed: [true, { option: true }],
  api: [async ({ context, baseURL, features, agreed }, use) => {
    const { api, check } = await mockContext(context, baseURL!, features, agreed)
    await use(api)
    check()
  }, { auto: true }],
})

// 回复会先显示，随后 assistant-ui 才把完成的消息和分支头一起写入 IndexedDB。
// 只在必须刷新页面的测试里等这次写入，避免刷新截断上一轮的保存。
export async function waitForSavedReply(page: Page, expected: string) {
  await expect.poll(() => page.evaluate(async text => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval").objectStore("keyval")
      const keys = await read(store.getAllKeys())
      for (const key of keys) {
        if (!String(key).includes(":messages:")) continue
        const { messages, headId } = JSON.parse(await read(store.get(key)))
        for (const { message } of messages) {
          if (message.id === headId && message.role === "assistant" && message.status?.type === "complete" &&
              message.content.some((part: { text?: string }) => part.text === text)) return true
        }
      }
      return false
    } finally { db.close() }
  }, expected)).toBe(true)
}

export async function storage(page: Page, suffix: string) {
  return page.evaluate(async suffix => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval").objectStore("keyval")
      const key = (await read(store.getAllKeys())).find(k => String(k).endsWith(":" + suffix))
      if (!key) return
      const raw = await read(store.get(key))
      return typeof raw === "string" ? JSON.parse(raw) : raw
    } finally { db.close() }
  }, suffix)
}
