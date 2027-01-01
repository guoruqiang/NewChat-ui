import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { say, startBackend } from "../../src/test/backend"
import { davDrive } from "../../src/test/dav"
import { testConfig } from "../../src/test/site"
import { home, mockContext, site, test } from "./mock-api"

const secret = "同步密码-12345"
const nextcloud = "https://cloud.example.test/remote.php/dav/files/student"
const config = { ...testConfig, syncServers: [{ id: "jianguoyun", name: "坚果云" }] }
type Drive = ReturnType<typeof davDrive>

/** 同一个网盘，既能经本站转发，也能由浏览器直接连接。 */
async function attach(context: BrowserContext, drive: Drive) {
  await context.route("**/config.json", route => route.fulfill({ json: config }))
  for (const prefix of ["/backend/dav/jianguoyun/", nextcloud + "/"]) {
    await context.route(url => (prefix.startsWith("/") ? url.pathname : url.href).startsWith(prefix), async route => {
      const request = route.request()
      const at = request.url().indexOf(prefix) + prefix.length
      const reply = drive.handle(request.method(), request.url().slice(at), await request.allHeaders(), new Uint8Array(request.postDataBuffer() ?? []))
      await route.fulfill({
        status: reply.status, body: typeof reply.body === "string" ? reply.body : reply.body && Buffer.from(reply.body),
        headers: { ...reply.headers, "access-control-allow-origin": "*" },
      })
    })
  }
}

async function secondDevice(browser: Browser, baseURL: string, drive: Drive) {
  const context = await browser.newContext()
  const { api, check } = await mockContext(context, baseURL)
  await attach(context, drive)
  return { page: await context.newPage(), api, async close() { check(); await context.close() } }
}

async function openSync(page: Page) {
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置" }).click()
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible()
  const back = page.getByRole("button", { name: "返回设置分类" })
  if (await back.isVisible()) await back.click()
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "数据" }).click()
  return page.getByRole("region", { name: "同步", exact: true })
}
const closeSettings = (page: Page) => page.getByRole("button", { name: "关闭", exact: true }).click()

async function turnOn(page: Page, kind = "坚果云") {
  const section = await openSync(page)
  await section.getByRole("button", { name: "设置同步" }).click()
  if (kind !== "坚果云") {
    await section.getByRole("button", { name: /^网盘，/ }).click()
    await page.getByRole("menuitemradio", { name: kind }).click()
    await section.getByLabel("网盘地址").fill(nextcloud)
  }
  await section.getByLabel("网盘账号").fill("student")
  await section.getByLabel("应用密码").fill("app-password")
  await section.getByRole("button", { name: "测试连接" }).click()
  await section.getByLabel("同步密码", { exact: true }).fill(secret)
  const again = section.getByLabel("再次输入同步密码")
  if (await again.isVisible()) await again.fill(secret)
  await section.getByRole("button", { name: "开启同步" }).click()
  await expect(section.getByText(/^已同步 · /)).toBeVisible()
  return section
}

async function syncNow(page: Page) {
  const section = await openSync(page)
  await section.getByRole("button", { name: "立即同步" }).click()
  await expect(section.getByText(/^已同步 · 刚刚/)).toBeVisible()
  await expect(section.getByRole("button", { name: "立即同步" })).toBeEnabled()
  await closeSettings(page)
}

const input = (page: Page) => page.getByRole("textbox", { name: "输入问题" })
async function ask(page: Page, text: string, reply: string) {
  await input(page).fill(text)
  await input(page).press("Enter")
  await expect(page.getByText(reply, { exact: true })).toBeVisible()
}

test("两台设备互相同步，正在打开的对话直接更新，草稿保留", async ({ page, context, browser, baseURL, api }) => {
  const drive = davDrive()
  await attach(context, drive)
  api.reply = "第一台的回答"
  await page.goto(home)
  await ask(page, "只有本机知道的问题", "第一台的回答")
  expect(drive.requests).toEqual([])
  await turnOn(page)
  await closeSettings(page)

  const other = await secondDevice(browser, baseURL!, drive)
  other.api.reply = "第二台的回答"
  await other.page.goto(home)
  await turnOn(other.page)
  await closeSettings(other.page)
  await other.page.getByRole("button", { name: "只有本机知道的问题", exact: true }).click()
  await expect(other.page.getByText("第一台的回答", { exact: true })).toBeVisible()
  await ask(other.page, "在第二台接着问", "第二台的回答")
  await syncNow(other.page)

  // 第一台一直开着这个对话，还有没发出的草稿。
  await input(page).fill("还没写完")
  await syncNow(page)
  await expect(page.getByText("第二台的回答", { exact: true })).toBeVisible()
  await expect(input(page)).toHaveValue("还没写完")
  api.reply = "接着第二台回答"
  await ask(page, "继续", "接着第二台回答")
  await expect.poll(() => JSON.parse(api.chats.at(-1)!).input.length).toBeGreaterThan(4)
  await page.reload()
  await page.getByRole("button", { name: "只有本机知道的问题", exact: true }).click()
  for (const text of ["第一台的回答", "第二台的回答", "接着第二台回答"]) await expect(page.getByText(text, { exact: true })).toBeVisible()

  // 网盘里只有密文，没有对话、文件名和密钥。
  const stored = [...drive.files].map(([name, { body }]) => name + Buffer.from(body).toString("utf8")).join("\n")
  for (const text of ["问题", "回答", "sk-browser-test", secret, "app-password"]) expect(stored).not.toContain(text)
  expect(drive.requests.every(({ headers }) => !JSON.stringify(headers).includes("sk-"))).toBe(true)
  await other.close()
})

test("正在生成时收到别的设备的消息，生成完再显示，两边都保留", async ({ page, context, browser, baseURL, api }) => {
  const drive = davDrive()
  await attach(context, drive)
  api.reply = "开头"
  await page.goto(home)
  await ask(page, "开始", "开头")
  await turnOn(page)
  await closeSettings(page)
  const other = await secondDevice(browser, baseURL!, drive)
  other.api.reply = "另一台的回答"
  await other.page.goto(home)
  await turnOn(other.page)
  await closeSettings(other.page)
  await other.page.getByRole("button", { name: "开始", exact: true }).click()
  await ask(other.page, "另一台的问题", "另一台的回答")
  await syncNow(other.page)

  let finish = () => {}
  const held = new Promise<void>(done => { finish = done })
  await page.route(testConfig.apiBase + "/v1/responses", async route => { await held; await route.fallback() })
  api.reply = "这一台的回答"
  await input(page).fill("这一台的问题")
  await input(page).press("Enter")
  await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible()
  await syncNow(page)
  await expect(page.getByText("这一台的问题", { exact: true })).toBeVisible()
  finish()
  await expect(page.getByText("这一台的回答", { exact: true })).toBeVisible()
  await syncNow(page)
  await expect(page.getByText("这一台的回答", { exact: true })).toBeVisible()
  // 两边在同一处各问了一句，成为两个分支，可以来回切换。
  await page.getByRole("button", { name: "上一个版本" }).click()
  await expect(page.getByText("另一台的回答", { exact: true })).toBeVisible()
  await syncNow(other.page)
  await expect(other.page.getByText("另一台的回答", { exact: true })).toBeVisible()
  await other.close()
})

test("正在看的对话在别的设备上删除后，转到新对话并带上草稿", async ({ page, context, browser, baseURL, api }) => {
  const drive = davDrive()
  await attach(context, drive)
  api.reply = "会被删掉"
  await page.goto(home)
  await ask(page, "要删除的对话", "会被删掉")
  await turnOn(page)
  await closeSettings(page)
  const other = await secondDevice(browser, baseURL!, drive)
  await other.page.goto(home)
  await turnOn(other.page)
  await closeSettings(other.page)
  const row = other.page.getByRole("button", { name: "要删除的对话", exact: true })
  await row.hover()
  await other.page.getByRole("button", { name: /更多/ }).first().click()
  await other.page.getByRole("menuitem", { name: "删除" }).click()
  await other.page.getByRole("button", { name: "确认删除" }).click()
  await expect(row).toHaveCount(0)
  await syncNow(other.page)

  await input(page).fill("没发出的话")
  await syncNow(page)
  await expect(page.getByRole("button", { name: "要删除的对话", exact: true })).toHaveCount(0)
  await expect(page.getByText("会被删掉", { exact: true })).toHaveCount(0)
  await expect(input(page)).toHaveValue("没发出的话")
  await other.close()
})

test("直连网盘：地址、账号和同步密码有误时说明原因，停用时可以删除网盘数据", async ({ page, context, browser, baseURL }) => {
  const drive = davDrive()
  await attach(context, drive)
  await page.goto(home)
  const section = await openSync(page)
  await section.getByRole("button", { name: "设置同步" }).click()
  await expect(section.getByText(/这个网盘不允许网页直接连接/)).toBeVisible()
  await section.getByRole("button", { name: /^网盘，/ }).click()
  await expect(page.getByRole("menuitemradio")).toHaveText(["坚果云", "Nextcloud", "OpenList", "其他 WebDAV"])
  await page.getByRole("menuitemradio", { name: "Nextcloud" }).click()
  await expect(section.getByText("数据由你的浏览器直接发送到网盘，不经过本站。")).toBeVisible()
  await section.getByLabel("网盘地址").fill("http://cloud.example.test/dav")
  await section.getByLabel("网盘账号").fill("student")
  await section.getByLabel("应用密码").fill("wrong")
  const test = section.getByRole("button", { name: "测试连接" })
  await test.click()
  await expect(section.getByRole("alert")).toHaveText("请填写以 https:// 开头的完整地址。")
  await section.getByLabel("网盘地址").fill(nextcloud)
  await test.click()
  await expect(section.getByRole("alert")).toHaveText("网盘账号或应用密码不对。 HTTP 401")
  await section.getByLabel("应用密码").fill("app-password")
  await test.click()
  await section.getByLabel("同步密码", { exact: true }).fill("short")
  await section.getByRole("button", { name: "开启同步" }).click()
  await expect(section.getByRole("alert")).toHaveText("同步密码至少 8 个字符。")
  await section.getByLabel("同步密码", { exact: true }).fill(secret)
  await section.getByLabel("再次输入同步密码").fill(secret + "x")
  await section.getByRole("button", { name: "开启同步" }).click()
  await expect(section.getByRole("alert")).toHaveText("两次输入的同步密码不一样。")
  await section.getByLabel("再次输入同步密码").fill(secret)
  await section.getByRole("button", { name: "开启同步" }).click()
  await expect(section.getByText(/^已同步 · /)).toBeVisible()
  expect(drive.requests.some(({ headers }) => headers.host?.includes("127.0.0.1"))).toBe(false)

  const other = await secondDevice(browser, baseURL!, drive)
  await other.page.goto(home)
  const second = await openSync(other.page)
  await second.getByRole("button", { name: "设置同步" }).click()
  await second.getByLabel("网盘账号").fill("student")
  await second.getByLabel("应用密码").fill("app-password")
  await second.getByRole("button", { name: "测试连接" }).click()
  await expect(second.getByText(/网盘里已有同步数据/)).toBeVisible()
  await second.getByLabel("同步密码", { exact: true }).fill("猜错的同步密码")
  await second.getByRole("button", { name: "开启同步" }).click()
  await expect(second.getByRole("alert")).toHaveText("同步密码不对，请重新输入。")
  await second.getByLabel("同步密码", { exact: true }).fill(secret)
  await second.getByRole("button", { name: "开启同步" }).click()
  await expect(second.getByText(/^已同步 · /)).toBeVisible()

  await section.getByRole("button", { name: "停用", exact: true }).click()
  const dialog = page.getByRole("alertdialog", { name: "停用同步？" })
  await dialog.getByRole("switch").click()
  await dialog.getByRole("button", { name: "停用并删除" }).click()
  await expect(section.getByRole("button", { name: "设置同步" })).toBeVisible()
  expect([...drive.files.keys()]).toEqual([])
  await second.getByRole("button", { name: "立即同步" }).click()
  await expect(second.getByRole("alert")).toHaveText("网盘里的同步数据不见了。本机记录还在，停用后可以重新设置。")
  await other.close()
})

test("收到的内容同时显示在其他标签页，清空本机记录不影响网盘和其他设备", async ({ page, context, browser, baseURL }) => {
  const drive = davDrive()
  await attach(context, drive)
  await page.goto(home)
  await turnOn(page)
  await closeSettings(page)
  const tab = await context.newPage()
  await tab.goto("/")
  await expect(input(tab)).toBeVisible()
  const other = await secondDevice(browser, baseURL!, drive)
  other.api.reply = "另一台的回答"
  await other.page.goto(home)
  await ask(other.page, "另一台的问题", "另一台的回答")
  await turnOn(other.page)
  await closeSettings(other.page)

  await syncNow(page)
  await expect(tab.getByRole("button", { name: "另一台的问题", exact: true })).toBeVisible()
  await tab.getByRole("button", { name: "另一台的问题", exact: true }).click()
  await expect(tab.getByText("另一台的回答", { exact: true })).toBeVisible()
  const section = await openSync(tab)
  await expect(section.getByText(/^已同步 · /)).toBeVisible()

  await tab.getByRole("button", { name: "清空本机对话记录" }).click()
  await expect(tab.getByText("会先停用本机的同步。网盘里的数据和其他设备上的记录保留。")).toBeVisible()
  await tab.getByRole("button", { name: "确认清空" }).click()
  await expect(tab.getByRole("button", { name: "另一台的问题", exact: true })).toHaveCount(0)
  const first = await openSync(page)
  await expect(first.getByRole("button", { name: "设置同步" })).toBeVisible()
  await closeSettings(page)
  await syncNow(other.page)
  await expect(other.page.getByText("另一台的回答", { exact: true })).toBeVisible()
  // 重新设置后，网盘里的记录又回到这台设备。
  await turnOn(tab)
  await closeSettings(tab)
  await expect(tab.getByRole("button", { name: "另一台的问题", exact: true })).toBeVisible()
  await other.close()
})

test("单位网盘经真实后端转发，日志里没有账号和内容", async ({ browser }) => {
  const drive = davDrive("student", "app")
  // 浏览器按 UTF-8 编码中文账号。内存网盘只认单字节，核对后换成它认识的账号。
  const utf8 = "Basic " + Buffer.from("student:应用密码").toString("base64")
  const files = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    const headers = Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, String(value)]))
    expect(headers.authorization).toBe(utf8)
    headers.authorization = "Basic " + btoa("student:app")
    const reply = drive.handle(req.method!, req.url!.slice("/dav/".length), headers, new Uint8Array(Buffer.concat(parts)))
    res.writeHead(reply.status, reply.headers).end(reply.body)
  }).listen(0, "127.0.0.1")
  await new Promise(ready => files.once("listening", ready))
  const server = await startBackend(call => call.path === "/v1/responses" ? say(call, ["经后端的", "回答"]) :
    call.res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: site.defaultModel, supported_endpoint_types: ["openai"] }] })), {
    web: "dist", config: testConfig, env: { CHAT_SYNC_SERVERS: `单位网盘=http://127.0.0.1:${(files.address() as AddressInfo).port}/dav` },
  })
  const devices = await Promise.all([1, 2].map(async () => {
    const context = await browser.newContext({ baseURL: server.url })
    const { check } = await mockContext(context, server.url)
    await context.route(server.url + "/**", route => route.continue())
    return { page: await context.newPage(), async close() { check(); await context.close() } }
  }))
  const turnOn = async (page: Page) => {
    const section = await openSync(page)
    await section.getByRole("button", { name: "设置同步" }).click()
    await section.getByRole("button", { name: /^网盘，/ }).click()
    await expect(page.getByRole("menuitemradio")).toHaveText(["坚果云", "Nextcloud", "OpenList", "其他 WebDAV", "单位网盘"])
    await page.getByRole("menuitemradio", { name: "单位网盘" }).click()
    await expect(section.getByText(/数据会经本站转发/)).toBeVisible()
    await section.getByLabel("网盘账号").fill("student")
    await section.getByLabel("应用密码").fill("应用密码")
    await section.getByRole("button", { name: "测试连接" }).click()
    await section.getByLabel("同步密码", { exact: true }).fill(secret)
    const again = section.getByLabel("再次输入同步密码")
    if (await again.isVisible()) await again.fill(secret)
    await section.getByRole("button", { name: "开启同步" }).click()
    await expect(section.getByText(/^已同步 · /)).toBeVisible()
    await closeSettings(page)
  }
  const [first, second] = devices.map(({ page }) => page)
  await first.goto(home)
  await ask(first, "经后端同步的问题", "经后端的回答")
  await turnOn(first)
  await second.goto(home)
  await turnOn(second)
  await second.getByRole("button", { name: "经后端同步的问题", exact: true }).click()
  await expect(second.getByText("经后端的回答", { exact: true })).toBeVisible()
  expect(drive.files.has("NewChat-ui/vault.json")).toBe(true)
  expect(drive.requests.every(({ headers }) => !JSON.stringify(headers).includes("sk-") && !("cookie" in headers) && !("referer" in headers))).toBe(true)
  for (const text of ["student", "应用密码", utf8.slice(6), "NewChat-ui/devices", secret]) expect(server.logs).not.toContain(text)
  await Promise.all(devices.map(device => device.close()))
  await server.close()
  files.closeAllConnections()
  files.close()
})

for (const [width, scheme] of [[1280, "light"], [390, "dark"]] as const) {
  test(`同步设置在窄屏和深色下完整显示 ${width} ${scheme}`, async ({ page, context }) => {
    await attach(context, davDrive())
    await page.emulateMedia({ colorScheme: scheme })
    await page.setViewportSize({ width, height: 800 })
    await page.goto(home)
    if (width < 768) await page.getByRole("button", { name: "打开对话列表" }).click()
    const section = await openSync(page)
    const shot = async (name: string) => {
      const { scrollWidth, clientWidth } = await section.evaluate(({ scrollWidth, clientWidth }) => ({ scrollWidth, clientWidth }))
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
      await section.evaluate(node => node.scrollIntoView({ block: "start" }))
      await page.screenshot({ path: `test-results/R/sync-${name}-${width}.png`, animations: "disabled" })
    }
    await shot("off")
    await section.getByRole("button", { name: "设置同步" }).click()
    await shot("relay")
    await section.getByLabel("网盘账号").fill("student")
    await section.getByLabel("应用密码").fill("app-password")
    await section.getByRole("button", { name: "测试连接" }).click()
    await expect(section.getByLabel("同步密码", { exact: true })).toBeVisible()
    await shot("password")
    await section.getByLabel("同步密码", { exact: true }).fill(secret)
    await section.getByLabel("再次输入同步密码").fill(secret)
    await section.getByRole("button", { name: "开启同步" }).click()
    await expect(section.getByText("已同步 · 刚刚")).toBeVisible()
    await shot("on")
    await section.getByRole("button", { name: "停用", exact: true }).click()
    await expect(page.getByRole("alertdialog", { name: "停用同步？" })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: `test-results/R/sync-stop-${width}.png`, animations: "disabled" })
  })
}
