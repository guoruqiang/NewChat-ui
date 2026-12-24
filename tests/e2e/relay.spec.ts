import { buffer } from "node:stream/consumers"
import { exportAll } from "./artifact-fixtures"
import { createServer, type ServerResponse } from "node:http"
import { expect, type Page } from "@playwright/test"
import { closeServers, listen } from "./relay-server"
import { createRelay } from "../../scripts/image-relay"
import { testConfig } from "../../src/test/site"
import { openComposerMenu } from "./controls"
import { home, loginLink, site, storage, test, waitForSavedReply } from "./mock-api"
import { ask, call, responses, setup, shot, turn } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
test.afterEach(closeServers)

const prompt = "一棵小树"
const draw = call("generate_image", "one", { prompt })
const triplet = call("generate_images", "many", { images: ["红", "绿", "蓝"].map(prompt => ({ prompt })) })
const answer = { data: [{ b64_json: png }], usage: { input_tokens: 1, output_tokens: 9 } }
const thread = (page: Page) => page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: prompt })
const picture = (page: Page) => page.getByRole("img", { name: "生成的图像" })
async function records(page: Page) {
  return page.evaluate(async () => {
    function read<T>(req: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      if (!db.objectStoreNames.contains("keyval")) return []
      const store = db.transaction("keyval").objectStore("keyval")
      return await Promise.all((await read(store.getAllKeys())).filter(k => String(k).includes(":relay:")).map(k => read(store.get(k))))
    } finally { db.close() }
  })
}

// 等检查待取图片的脚本加载并查完，再确认没有打开原对话，也没有在后台取图。
async function staysOnNewChat(page: Page, paths: string[]) {
  await expect.poll(() => page.evaluate(() =>
    performance.getEntriesByType("resource").some(entry => /assets\/image-jobs-.*\.js/.test(entry.name)))).toBe(true)
  await page.waitForTimeout(500)
  await expect(page.getByRole("main").getByText(prompt)).toHaveCount(0)
  await expect(picture(page)).toHaveCount(0)
  const before = paths.length
  await page.waitForTimeout(300)
  expect(paths).toHaveLength(before)
}

async function patch(page: Page, threadId: string, scenario: string) {
  await page.evaluate(async ({ threadId, scenario }) => {
    const read = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval", "readwrite").objectStore("keyval")
      const keys = (await read(store.getAllKeys())).map(String)
      if (scenario === "expired") {
        const key = keys.find(k => k.includes(":relay:"))!
        const job = await read(store.get(key))
        await read(store.put({ ...job, created: Date.now() - 71 * 60_000 }, key))
        return
      }
      const key = keys.find(k => k.endsWith(":threads"))!
      const rows = JSON.parse(await read(store.get(key)))
      const row = rows.find((r: { remoteId: string }) => r.remoteId === threadId)
      if (scenario === "archived") row.status = "archived"
      else row.custom = { ...row.custom, locked: true }
      await read(store.put(JSON.stringify(rows), key))
    } finally { db.close() }
  }, { threadId, scenario })
}

async function fixture(page: Page, scenario: string) {
  const bodies: Buffer[] = []
  const calls: string[] = []
  const paths: string[] = []
  const pending: ServerResponse[] = []
  const chats: string[] = []
  let closed = false
  let offline = false
  let direct = 0
  const url = await listen(createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      expect(req.headers.authorization).toBeUndefined()
      return res.writeHead(401, { "content-type": scenario === "wrong" ? "text/html" : "application/json" }).end("{}")
    }
    bodies.push(await buffer(req))
    calls.push(req.url!)
    expect(req.headers.authorization).toBe("Bearer sk-browser-test")
    pending.push(res)
    res.once("close", () => { if (!res.writableFinished) closed = true })
  }))
  const relay = createRelay(url, { wait: 100, jobs: scenario === "full" ? 0 : 10 })
  const relayUrl = await listen(createServer((req, res) => { if (!relay.handle(req, res)) res.writeHead(404).end() }))
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, imageRelay: true } }))
  await page.route("**/relay/**", async route => {
    const request = route.request()
    const { pathname, search } = new URL(request.url())
    paths.push(request.method() + " " + pathname + search)
    expect(search).not.toContain("sk-")
    if (scenario === "missing") return route.fulfill({ status: 404 })
    if (offline && request.method() === "GET") return route.abort()
    const response = await route.fetch({ url: relayUrl + pathname + search })
    return route.fulfill({ response })
  })
  await page.route(responses, route => {
    chats.push(route.request().postData()!)
    if (scenario === "triplet") return route.fulfill(turn("responses", chats.length === 1 ? [triplet] :
      chats.length === 2 ? [{ ...triplet, call_id: "repeated" }] : "恢复后核对完成"))
    return route.fulfill(turn("responses", chats.length === 1 ? [draw] : "已经画好"))
  })
  await page.route(site.apiBase + "/v1/images/*", route => {
    direct++
    return route.fulfill({ json: answer })
  })
  await setup(page, 1280, "light", "")
  if (scenario === "temporary") await page.getByRole("button", { name: "临时聊天" }).click()
  if (scenario === "agent" || scenario === "triplet") await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, prompt)
  return {
    relay, calls, bodies, paths, pending, chats, setOffline(value: boolean) { offline = value },
    finish() { pending[0].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer)) },
    get closed() { return closed }, get direct() { return direct },
  }
}

for (const scenario of ["refresh", "agent", "switch", "offline", "stop", "temporary"]) {
  test("中继取回同一张图片并释放内存 " + scenario, async ({ page }) => {
    const server = await fixture(page, scenario)
    await expect.poll(() => server.calls.length).toBe(1)
    const local = await records(page)
    if (scenario === "temporary") expect(local).toEqual([])
    else {
      expect(local).toHaveLength(1)
      expect(JSON.stringify(local)).not.toContain("sk-browser-test")
    }
    if (scenario === "refresh" || scenario === "agent") {
      await page.reload()
      await expect(page.getByText("正在取回图片")).toBeVisible()
    }
    if (scenario === "switch") await page.getByRole("button", { name: "新对话" }).click()
    if (scenario === "offline") {
      server.setOffline(true)
      await expect.poll(() => server.paths.filter(path => path.startsWith("GET")).length).toBeGreaterThan(1)
    }
    if (scenario === "stop") {
      await page.getByRole("button", { name: "停止生成" }).click()
      await expect.poll(() => server.closed).toBe(true)
    } else {
      server.finish()
      if (scenario === "switch") await thread(page).click()
      if (scenario === "offline") {
        server.setOffline(false)
        await page.evaluate(() => dispatchEvent(new Event("online")))
      }
      await expect(picture(page)).toHaveCount(1)
      await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
      if (scenario === "agent") {
        await expect(page.getByRole("button", { name: "从已保存步骤继续" })).toBeVisible()
        const repo = await storage(page, "messages:" + local[0].threadId)
        const parts = repo.messages.find((m: { message: { id: string } }) => m.message.id === local[0].messageId).message.content
        const state = parts.find((p: { name: string }) => p.name === "task").data
        expect(state.calls[0]).toMatchObject({ id: "one", phase: "completed", output: "已生成 img1" })
        expect(state.uncertain).not.toContain("generate_image")
      }
    }
    await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
    await expect.poll(() => records(page)).toEqual([])
    expect(server.calls).toEqual(["/v1/images/generations"])
    expect(server.direct).toBe(0)
    if (scenario !== "stop") {
      const usage = await storage(page, "usage")
      expect(usage.filter((u: { model: string }) => u.model === "gpt-image-2.6-flare")).toMatchObject([{ output: 9, requests: 1 }])
    }
  })
}

for (const scenario of ["missing", "wrong", "full"]) {
  test("中继确认未受理后只直连一次 " + scenario, async ({ page }) => {
    const server = await fixture(page, scenario)
    await expect(picture(page)).toHaveCount(1)
    expect(server.calls).toHaveLength(0)
    expect(server.direct).toBe(1)
    expect(await records(page)).toEqual([])
    expect(server.relay.usage()).toEqual({ jobs: 0, bytes: 0 })
  })
}

test("切换密钥不提交或取回原图，切回原密钥能重连", async ({ page }) => {
  const server = await fixture(page, "key")
  await expect.poll(() => server.calls.length).toBe(1)
  await page.goto(loginLink("sk-another-test"))
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(thread(page)).toHaveCount(0)
  expect(server.relay.usage().jobs).toBe(1)
  server.finish()
  await page.goto(home)
  await page.reload()
  await thread(page).click()
  await expect(picture(page)).toHaveCount(1)
  expect(server.calls).toHaveLength(1)
  await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
})

test("画完并保存后刷新，停在空白新对话", async ({ page }) => {
  const server = await fixture(page, "refresh")
  await expect.poll(() => server.calls.length).toBe(1)
  server.finish()
  await waitForSavedReply(page, "已经画好")
  await expect.poll(() => records(page)).toEqual([])
  await page.reload()
  await expect(thread(page)).toBeVisible()
  await staysOnNewChat(page, server.paths)
})

for (const scenario of ["typing", "locked", "archived", "expired"]) {
  test("有图未取完时不自动切换 " + scenario, async ({ page }) => {
    const server = await fixture(page, "refresh")
    await expect.poll(() => server.calls.length).toBe(1)
    const [{ threadId }] = await records(page)
    if (scenario !== "typing") await patch(page, threadId, scenario)
    let release = () => {}
    if (scenario === "typing") {
      // 脚本较慢时用户已经开始输入，之后不能再把页面切走。
      const typed = new Promise<void>(resolve => { release = resolve })
      await page.route(/assets\/image-jobs-.*\.js/, async route => { await typed; await route.continue() })
    }
    await page.reload()
    const input = page.locator("[data-chat-input]")
    await expect(input).toBeVisible()
    if (scenario === "typing") {
      await expect(thread(page)).toBeVisible()
      await input.pressSequentially("另一个问题")
      release()
    }
    await staysOnNewChat(page, server.paths)
    await expect(input).toHaveValue(scenario === "typing" ? "另一个问题" : "")
    expect(await records(page)).toHaveLength(1)
  })
}

for (const touch of [true, false]) test.describe("自动返回后的输入焦点", () => {
  test.use({ hasTouch: touch, isMobile: touch })
  test(touch ? "触屏收起键盘，露出取图进度" : "桌面仍可直接输入", async ({ page }) => {
    const server = await fixture(page, "refresh")
    await expect.poll(() => server.calls.length).toBe(1)
    await page.reload()
    await expect(page.getByText("正在取回图片")).toBeVisible()
    const input = page.locator("[data-chat-input]")
    if (touch) await expect(input).not.toBeFocused()
    else await expect(input).toBeFocused()
    server.finish()
    await expect(picture(page)).toHaveCount(1)
    if (touch) await expect(input).not.toBeFocused()
    else await expect(input).toBeFocused()
  })
})

test("另一个标签页正在画图时，新开的标签页停在新对话", async ({ page, context }) => {
  const server = await fixture(page, "refresh")
  await expect.poll(() => server.calls.length).toBe(1)
  const second = await context.newPage()
  await second.route("**/config.json", route => route.fulfill({ json: { ...testConfig, imageRelay: true } }))
  await second.route(site.apiBase + "/**", route => route.fulfill({ json: { data: [] } }))
  const paths: string[] = []
  await second.route("**/relay/**", route => { paths.push(route.request().url()); return route.abort() })
  await second.goto("/")
  await expect(thread(second)).toBeVisible()
  await staysOnNewChat(second, paths)
  server.finish()
  await expect(picture(page)).toHaveCount(1)
  expect(server.calls).toHaveLength(1)
})

test("刷新后删除正在取回的会话，中断上游并清空记录", async ({ page }) => {
  const server = await fixture(page, "remove")
  await expect.poll(() => server.calls.length).toBe(1)
  await page.reload()
  await thread(page).click()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  const row = page.locator('[data-slot="aui_thread-list-item"]').filter({ hasText: prompt })
  await row.hover()
  await row.getByRole("button", { name: "更多操作" }).click()
  await page.getByRole("menuitem", { name: "删除", exact: true }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
  await expect.poll(() => server.closed).toBe(true)
  await expect.poll(() => records(page)).toEqual([])
  expect(server.calls).toHaveLength(1)
  expect(server.relay.usage()).toEqual({ jobs: 0, bytes: 0 })
})

for (const mode of ["direct", "relay", "reload"]) {
  test("框选重画逐像素核对同宽高比缩放、透明背景和原图保留 " + mode, async ({ page }) => {
    const [original, edited] = await page.evaluate(() => [1, 2].map(scale => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 48 * scale, height: 32 * scale })
      const ctx = canvas.getContext("2d")!
      ctx.fillStyle = scale === 1 ? "red" : "blue"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      if (scale === 1) ctx.clearRect(0, 0, 6, 32)
      return canvas.toDataURL().split(",")[1]
    }))
    const result = (data: string) => ({ data: [{ b64_json: data }] })
    let count = 0
    const server = mode === "direct" ? undefined : await fixture(page, "region")
    if (server) {
      await expect.poll(() => server.calls.length).toBe(1)
      server.pending[0].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result(original)))
    } else {
      await setup(page, 1280, "light", "")
      await page.route(responses, route => route.fulfill(turn("responses", ++count === 1 ? [draw] : "已经画好")))
      await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: result(original) }))
      await page.route(site.apiBase + "/v1/images/edits", route => route.fulfill({ json: result(edited) }))
      await ask(page, prompt)
    }
    await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
    await picture(page).click()
    await page.getByRole("button", { name: "编辑区域" }).click()
    await page.locator('canvas[aria-label="编辑区域"]').press("ArrowRight")
    await page.getByRole("textbox", { name: "描述要做的修改" }).fill("改蓝")
    await page.getByRole("button", { name: "局部重画" }).click()
    if (server) {
      await expect.poll(() => server.calls).toEqual(["/v1/images/generations", "/v1/images/edits"])
      if (mode === "reload") {
        const pending = JSON.stringify(await records(page))
        expect(pending).not.toContain(original)
        expect(pending).not.toContain("mask")
        await page.reload()
        await thread(page).click()
        await expect(page.getByText("正在取回图片")).toBeVisible()
      }
      server.pending[1].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result(edited)))
    }
    await expect(picture(page)).toHaveCount(2)
    await expect(picture(page).first()).toHaveAttribute("src", "data:image/png;base64," + original)
    const actual = await picture(page).last().evaluate(async (el: HTMLImageElement) => {
      await el.decode()
      const canvas = Object.assign(document.createElement("canvas"), { width: el.naturalWidth, height: el.naturalHeight })
      const ctx = canvas.getContext("2d")!
      ctx.drawImage(el, 0, 0)
      const pixels = ctx.getImageData(0, 0, 48, 32).data
      let wrong = 0
      for (let y = 0; y < 32; y++) for (let x = 0; x < 48; x++) {
        const expected = x < 6 ? [0, 0, 0, 0] : x >= 12 && x < 36 && y >= 8 && y < 24 ? [0, 0, 255, 255] : [255, 0, 0, 255]
        if (expected.some((v, i) => pixels[(48 * y + x) * 4 + i] !== v)) wrong++
      }
      return [el.naturalWidth, el.naturalHeight, wrong]
    })
    expect(actual).toEqual([48, 32, 0])
    expect(server?.chats.length ?? count).toBe(2)
  })
}

const eventLine = (body: object) => "data: " + JSON.stringify(body) + "\n\n"
async function storedText(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const req = indexedDB.open("keyval-store")
      req.onsuccess = () => resolve(req.result)
    })
    try {
      const req = db.transaction("keyval").objectStore("keyval").getAll()
      return await new Promise<string>(resolve => { req.onsuccess = () => resolve(JSON.stringify(req.result)) })
    } finally { db.close() }
  })
}

for (const scenario of ["direct", "reconnect", "refresh"]) {
  test("预览帧只在内存展示，断线和刷新取回最终图 " + scenario, async ({ page }) => {
    const draft = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 240, height: 160 })
      const ctx = canvas.getContext("2d")!
      ctx.fillStyle = "#e6f0fa"
      ctx.fillRect(0, 0, 240, 160)
      ctx.fillStyle = "#416d58"
      ctx.fillRect(116, 70, 8, 70)
      ctx.beginPath()
      ctx.arc(120, 62, 42, 0, Math.PI * 2)
      ctx.fill()
      return canvas.toDataURL().split(",")[1]
    })
    const first = eventLine({ type: "image_generation.partial_image", b64_json: draft })
    const end = eventLine({ type: "image_generation.completed", b64_json: png, usage: answer.usage })
    const preview = page.getByRole("img", { name: "生成中的预览图" })
    let server
    if (scenario === "direct") {
      // Playwright 的 fulfill 会一次交付整个响应。在浏览器内按真实帧边界分两次交付已拦截的响应。
      await page.addInitScript(({ path, first, end }) => {
        const original = window.fetch
        window.fetch = async (input, init) => {
          if (String(input) !== path) return original(input, init)
          const response = await original(input, init)
          if (!response.ok) return response
          return new Response(new ReadableStream({
            start(ctrl) {
              const enc = new TextEncoder()
              ctrl.enqueue(enc.encode(first))
              window.addEventListener("test-final", () => { ctrl.enqueue(enc.encode(end)); ctrl.close() }, { once: true })
            },
          }), { headers: { "Content-Type": "text/event-stream" } })
        }
      }, { path: site.apiBase + "/v1/images/generations", first, end })
      let calls = 0
      await page.route(responses, route => route.fulfill(turn("responses", ++calls === 1 ? [draw] : "已经画好")))
      await page.route(site.apiBase + "/v1/images/generations", route => {
        expect(route.request().postDataJSON()).toMatchObject({ stream: true, partial_images: 2 })
        return route.fulfill({ status: 200, body: "" })
      })
      await setup(page, 390, "dark", "")
      await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
      await ask(page, prompt)
    } else {
      server = await fixture(page, "preview")
      await expect.poll(() => server!.calls.length).toBe(1)
      expect(JSON.parse(server.bodies[0].toString())).toMatchObject({ stream: true, partial_images: 2 })
      server.pending[0].writeHead(200, { "content-type": "text/event-stream; charset=utf-8" }).write(first)
    }
    await expect(preview).toHaveAttribute("src", "data:image/png;base64," + draft)
    await expect(picture(page)).toHaveCount(0)
    expect(await storedText(page)).not.toContain(draft)
    await shot(page, "v04/preview-" + scenario)
    if (server) {
      if (scenario === "refresh") {
        await page.reload()
        await expect(preview).toHaveAttribute("src", "data:image/png;base64," + draft)
      } else {
        const offset = "?from=" + Buffer.byteLength(first)
        server.setOffline(true)
        await expect.poll(() => server!.paths.filter(p => p.endsWith(offset)).length).toBeGreaterThanOrEqual(2)
        await expect(preview).toBeVisible()
        server.setOffline(false)
        await page.evaluate(() => window.dispatchEvent(new Event("online")))
      }
      server.pending[0].end(end)
    } else await page.evaluate(() => window.dispatchEvent(new Event("test-final")))
    await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
    await expect(preview).toHaveCount(0)
    if (server) {
      expect(server.calls).toHaveLength(1)
      expect(server.direct).toBe(0)
      await expect.poll(() => records(page)).toEqual([])
    }
    expect(await storedText(page)).not.toContain(draft)
    if (scenario === "reconnect") {
      const backup = JSON.stringify(await exportAll(page))
      expect(backup).not.toContain(draft)
      expect(backup).toContain(png)
    }
  })
}

test("中继拒绝流式参数后以新编号重试，后续同模型不再发送预览参数", async ({ page }) => {
  const server = await fixture(page, "retry")
  await expect.poll(() => server.calls.length).toBe(1)
  server.pending[0].writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "不支持 stream" } }))
  await expect.poll(() => server.calls.length).toBe(2)
  server.pending[1].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
  await expect(page.getByText("已经画好")).toBeVisible()
  await page.getByRole("button", { name: "图片操作" }).click()
  await page.getByRole("menuitem", { name: "重新生成图片" }).click()
  await expect.poll(() => server.calls.length).toBe(3)
  server.pending[2].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
  await expect(picture(page)).toHaveCount(2)
  const [first, second, third] = server.bodies.map(value => JSON.parse(value.toString()))
  expect(first).toEqual({ ...second, stream: true, partial_images: 2 })
  expect(second).not.toHaveProperty("stream")
  expect(second).not.toHaveProperty("partial_images")
  expect(third).toEqual(second)
  expect(new Set(server.paths.filter(path => path.startsWith("POST "))).size).toBe(3)
  expect(server.direct).toBe(0)
  await expect.poll(() => records(page)).toEqual([])
})

for (const red of [true, false]) test("多图已有一张落库，刷新后" + (red ? "再取回一张" : "其余都失败") + "，确认恢复不会整批重画", async ({ page }) => {
  const server = await fixture(page, "triplet")
  await expect.poll(() => server.calls.length).toBe(3)
  const local = await records(page)
  expect(local).toHaveLength(3)
  const { threadId, messageId } = local[0]
  const get = async () => (await storage(page, "messages:" + threadId))?.messages
    .find((entry: { message: { id: string } }) => entry.message.id === messageId)?.message.content
  const colors = await page.evaluate(() => ["red", "green"].map(color => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 160, height: 120 })
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 160, 120)
    return canvas.toDataURL().split(",")[1]
  }))
  const respond = (color: string, status: number, data: object) => {
    const index = server.bodies.findIndex(body => JSON.parse(body.toString()).prompt === color)
    server.pending[index].writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data))
  }
  respond("绿", 200, { data: [{ b64_json: colors[1] }] })
  await expect(picture(page)).toHaveCount(1)
  await expect.poll(async () => JSON.stringify(await get())).toContain(colors[1])
  await expect.poll(() => server.relay.usage().jobs).toBe(2)
  await page.reload()
  await thread(page).click()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  if (red) respond("红", 200, { data: [{ b64_json: colors[0] }] })
  else respond("红", 429, { error: { message: "限流" } })
  respond("蓝", 500, { error: { message: "渠道出图失败 sk-test-hidden" } })
  await expect.poll(() => records(page)).toEqual([])
  await expect(picture(page)).toHaveCount(red ? 2 : 1)
  const content = await get()
  const state = content.find((part: { name?: string }) => part.name === "task").data
  expect(state.imageBudget).toEqual({ requests: 3, images: red ? 2 : 1, created: red ? 2 : 1 })
  expect(state.calls[0]).toMatchObject({ phase: "completed", images: red ? { 0: "img2", 1: "img1" } : { 1: "img1" } })
  expect(state.calls[0].output).toMatch(red ? /1\. img2\n2\. img1\n3\. / : /1\. .+\n2\. img1\n3\. /)
  expect(state.uncertain).not.toContain("generate_images")
  expect(state.calls[0].output).toMatch(/3\. HTTP 500 .*渠道出图失败/)
  if (!red) expect(state.calls[0].output).toMatch(/1\. HTTP 429 .*限流/)
  expect(JSON.stringify(content)).not.toContain("sk-test-hidden")
  await expect(page.getByText(/渠道出图失败/).first()).toBeVisible()
  await page.getByRole("button", { name: "从已保存步骤继续" }).click()
  await page.getByRole("button", { name: "确认恢复" }).click()
  await expect(page.getByText("恢复后核对完成", { exact: true })).toBeVisible()
  expect(server.calls).toHaveLength(3)
  expect(server.direct).toBe(0)
  expect(server.chats[2]).toContain(red ? "img2" : "img1")
  expect(server.chats[2]).toContain("渠道出图失败")
  expect(server.chats[2]).not.toContain("sk-test-hidden")
  await expect(picture(page)).toHaveCount(red ? 2 : 1)
  await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
})

test("本机取回记录写满，历史先保存后刷新，仍只记一次用量和一张图", async ({ page }) => {
  const server = await fixture(page, "full-record")
  await expect.poll(() => server.calls.length).toBe(1)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(value, key) {
      if (String(key).includes(":relay:") && value?.image) throw new DOMException("full", "QuotaExceededError")
      return put.call(this, value, key)
    }
  })
  server.finish()
  await waitForSavedReply(page, "已经画好")
  await expect(picture(page)).toHaveCount(1)
  const usage = async () => (await storage(page, "usage") ?? []).filter((u: { model: string }) => u.model === site.imageModel)
  expect(await usage()).toEqual([])
  expect(server.relay.usage().jobs).toBe(1)
  await page.reload()
  await thread(page).click()
  await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
  await expect.poll(() => records(page)).toEqual([])
  await expect(picture(page)).toHaveCount(1)
  await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
  expect(await usage()).toMatchObject([{ output: 9, requests: 1 }])
  expect(server.calls).toEqual(["/v1/images/generations"])
  expect(server.paths.filter(path => path.startsWith("DELETE "))).toHaveLength(1)
})
