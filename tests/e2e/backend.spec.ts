import { expect, type Page } from "@playwright/test"
import { button, exportAll } from "./artifact-fixtures"
import { json, line, records, respond, test, type Server } from "./backend"
import { openComposerMenu, selectCategory } from "./controls"
import { home, loginLink, site, storage, test as direct, waitForSavedReply } from "./mock-api"
import { ask, call, responses, setup, shot, turn } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="

const prompt = "一棵小树"
const draw = call("generate_image", "one", { prompt })
const triplet = call("generate_images", "many", { images: ["红", "绿", "蓝"].map(prompt => ({ prompt })) })
const answer = { data: [{ b64_json: png }], usage: { input_tokens: 1, output_tokens: 9 } }
const thread = (page: Page) => page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: prompt })
const picture = (page: Page) => page.getByRole("img", { name: "生成的图像" })
const stop = (page: Page) => button(page, "停止生成")
// 刷新后本页没有发起请求，停止按钮只在取回期间出现。
const collecting = stop
const start = (server: Server) => server.chats.at(-1)!.res.writeHead(200, { "content-type": "text/event-stream" })
const write = (server: Server, delta: string) => server.chats.at(-1)!.res.write(line({ type: "response.output_text.delta", delta }))
const think = (server: Server, delta: string, part = 0) => server.chats.at(-1)!.res.write(line({
  type: "response.reasoning_summary_text.delta", item_id: "thought", output_index: 0, summary_index: part, delta }))
const finish = (server: Server) => server.chats.at(-1)!.res.end(line({ type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 5 } } }))

/** 后端的数据库和本机的待取记录都已清空。 */
async function cleared(page: Page, server: Server) {
  await expect.poll(() => records(page)).toEqual([])
  await expect.poll(() => server.rows()).toEqual([0, 0])
}

/** 记录浏览器发往后端的任务请求。 */
function watch(page: Page) {
  const list: string[] = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (!url.pathname.startsWith("/backend/jobs/")) return
    expect(url.search).not.toContain("sk-")
    list.push(request.method() + " " + url.pathname + url.search)
  })
  return list
}

// 等取回脚本加载并查完，再确认没有打开原对话，也没有在后台取回。
async function staysOnNewChat(page: Page, paths: string[]) {
  await expect.poll(() => page.evaluate(() =>
    performance.getEntriesByType("resource").some(entry => /assets\/recovery-.*\.js/.test(entry.name)))).toBe(true)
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
        for (const key of keys.filter(k => /:(relay|reply-job):/.test(k))) {
          const job = await read(store.get(key))
          await read(store.put({ ...job, created: Date.now() - 91 * 60_000 }, key))
        }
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

async function fixture(page: Page, server: Server, scenario: string) {
  server.answers.chat = (target, count) => respond(target, scenario === "triplet"
    ? count === 1 ? [triplet] : count === 2 ? [{ ...triplet, call_id: "repeated" }] : "恢复后核对完成"
    : count === 1 ? [draw] : "已经画好")
  const paths = watch(page)
  await setup(page, 1280, "light", "")
  if (scenario === "temporary") await page.getByRole("button", { name: "临时聊天" }).click()
  if (scenario === "agent" || scenario === "triplet") await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, prompt)
  await expect.poll(() => server.images.length).toBe(scenario === "triplet" ? 3 : 1)
  for (const { headers } of [...server.chats, ...server.images]) expect(headers.authorization).toBe("Bearer sk-browser-test")
  return paths
}
const images = (page: Page) => records(page, "relay")
const finishImage = (server: Server, index = 0) => json(server.images[index], answer)

for (const scenario of ["refresh", "agent", "switch", "offline", "stop", "temporary"]) {
  test("取回同一张图片并清空临时内容 " + scenario, async ({ page, context, server }) => {
    const paths = await fixture(page, server, scenario)
    const local = await images(page)
    if (scenario === "temporary") expect(await records(page)).toEqual([])
    else {
      expect(local).toHaveLength(1)
      expect(JSON.stringify(local)).not.toContain("sk-browser-test")
    }
    if (scenario === "refresh" || scenario === "agent") {
      await page.reload()
      await expect(page.getByText("正在取回图片")).toBeVisible()
    }
    if (scenario === "switch") await page.getByRole("button", { name: "新对话" }).click()
    if (scenario === "offline") await context.setOffline(true)
    if (scenario === "stop") {
      await stop(page).click()
      await expect.poll(() => server.images[0].closed).toBe(true)
    } else {
      finishImage(server)
      if (scenario === "switch") await thread(page).click()
      if (scenario === "offline") {
        await page.waitForTimeout(500)
        await context.setOffline(false)
      }
      await expect(picture(page)).toHaveCount(1)
      await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
      // 工作任务取回图片后自动接着做，不必确认。
      if (scenario !== "refresh") await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
      await expect(stop(page)).toHaveCount(0)
      await expect(page.getByText(/回复未完成|没有做完/)).toHaveCount(0)
    }
    await cleared(page, server)
    expect(server.images).toHaveLength(1)
    expect(server.images[0].path).toBe("/v1/images/generations")
    expect(paths.filter(path => path.startsWith("PUT ") && path.endsWith("kind=image"))).toHaveLength(1)
    if (scenario !== "stop") {
      const usage = await storage(page, "usage")
      expect(usage.filter((u: { model: string }) => u.model === site.imageModel)).toMatchObject([{ output: 9, requests: 1 }])
    }
  })
}

test("后端没有受理时显示原因和状态码，不改走直连", async ({ page, server }) => {
  server.answers.chat = target => respond(target, [draw])
  await page.route("**/backend/jobs/*?kind=image", route => route.fulfill({ status: 503, headers: { "x-job-state": "none" },
    json: { error: { message: "正在处理的请求太多，请稍后重试。" } } }))
  await setup(page, 1280, "light", "")
  await ask(page, prompt)
  await expect(page.getByText(/HTTP 503 .*正在处理的请求太多，请稍后重试。/).first()).toBeVisible()
  expect(server.images).toHaveLength(0)
  await cleared(page, server)
})

test("切换密钥不提交或取回原图，切回原密钥能重连", async ({ page, server }) => {
  await fixture(page, server, "key")
  await page.goto(loginLink("sk-another-test"))
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(thread(page)).toHaveCount(0)
  expect(server.rows()[0]).toBeGreaterThan(0)
  finishImage(server)
  await page.goto(home)
  await page.reload()
  await expect(picture(page)).toHaveCount(1)
  expect(server.images).toHaveLength(1)
  await cleared(page, server)
})

test("画完并保存后刷新，停在空白新对话", async ({ page, server }) => {
  const paths = await fixture(page, server, "refresh")
  finishImage(server)
  await waitForSavedReply(page, "已经画好")
  await cleared(page, server)
  await page.reload()
  await expect(thread(page)).toBeVisible()
  await staysOnNewChat(page, paths)
})

for (const scenario of ["typing", "locked", "archived", "expired"]) {
  test("有内容未取完时不自动切换 " + scenario, async ({ page, server }) => {
    const paths = await fixture(page, server, "refresh")
    const [{ threadId }] = await images(page)
    if (scenario !== "typing") await patch(page, threadId, scenario)
    let release = () => {}
    if (scenario === "typing") {
      // 脚本较慢时用户已经开始输入，之后不能再把页面切走。
      const typed = new Promise<void>(resolve => { release = resolve })
      await page.route(/assets\/recovery-.*\.js/, async route => { await typed; await route.continue() })
    }
    paths.length = 0
    await page.reload()
    const input = page.locator("[data-chat-input]")
    await expect(input).toBeVisible()
    if (scenario === "typing") {
      await expect(thread(page)).toBeVisible()
      await input.pressSequentially("另一个问题")
      release()
    }
    await page.waitForTimeout(800)
    await expect(page.getByRole("main").getByText(prompt)).toHaveCount(0)
    await expect(input).toHaveValue(scenario === "typing" ? "另一个问题" : "")
    if (scenario === "locked" || scenario === "archived") {
      expect(paths).toEqual([])
      expect(await images(page)).toHaveLength(1)
    }
    if (scenario !== "typing") return
    // 停在新对话时仍在后台取回，完成后只提醒，不跳走。
    finishImage(server)
    await cleared(page, server)
    await expect(page.getByRole("main").getByText(prompt)).toHaveCount(0)
    await expect(input).toHaveValue("另一个问题")
    await expect.poll(() => page.evaluate(() => Object.entries(localStorage).find(([key]) => key.endsWith(":unread"))?.[1])).toContain("done")
  })
}

for (const touch of [true, false]) test.describe("自动返回后的输入焦点", () => {
  test.use({ hasTouch: touch, isMobile: touch })
  test(touch ? "触屏收起键盘，露出取图进度" : "桌面仍可直接输入", async ({ page, server }) => {
    await fixture(page, server, "refresh")
    await page.reload()
    await expect(page.getByText("正在取回图片")).toBeVisible()
    const input = page.locator("[data-chat-input]")
    if (touch) await expect(input).not.toBeFocused()
    else await expect(input).toBeFocused()
    finishImage(server)
    await expect(picture(page)).toHaveCount(1)
    if (touch) await expect(input).not.toBeFocused()
    else await expect(input).toBeFocused()
  })
})

test("另一个标签页正在画图时，新开的标签页停在新对话", async ({ page, context, server }) => {
  await fixture(page, server, "refresh")
  const second = await context.newPage()
  const paths = watch(second)
  await second.goto("/")
  await expect(thread(second)).toBeVisible()
  await staysOnNewChat(second, paths)
  expect(paths).toEqual([])
  // 在新标签页打开同一对话时显示正在生成，对方写完后自动更新。
  await thread(second).click()
  finishImage(server)
  await expect(picture(page)).toHaveCount(1)
  await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
  await expect(second.getByText("已经画好", { exact: true })).toBeVisible()
  await expect(picture(second)).toHaveCount(1)
  expect(server.images).toHaveLength(1)
  await cleared(page, server)
})

test("刷新后删除正在取回的会话，中断上游并清空记录", async ({ page, server }) => {
  await fixture(page, server, "remove")
  await page.reload()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  const row = page.locator('[data-slot="aui_thread-list-item"]').filter({ hasText: prompt })
  await row.hover()
  await row.getByRole("button", { name: "更多操作" }).click()
  await page.getByRole("menuitem", { name: "删除", exact: true }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
  await expect.poll(() => server.images[0].closed).toBe(true)
  await cleared(page, server)
  expect(server.images).toHaveLength(1)
})

for (const mode of ["online", "reload"]) {
  test("框选重画逐像素核对同宽高比缩放、透明背景和原图保留 " + mode, async ({ page, server }) => {
    const [original, edited] = await page.evaluate(() => [1, 2].map(scale => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 48 * scale, height: 32 * scale })
      const ctx = canvas.getContext("2d")!
      ctx.fillStyle = scale === 1 ? "red" : "blue"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      if (scale === 1) ctx.clearRect(0, 0, 6, 32)
      return canvas.toDataURL().split(",")[1]
    }))
    const result = (data: string) => ({ data: [{ b64_json: data }] })
    await fixture(page, server, "region")
    json(server.images[0], result(original))
    await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
    await picture(page).click()
    await page.getByRole("button", { name: "编辑区域" }).click()
    await page.locator('canvas[aria-label="编辑区域"]').press("ArrowRight")
    await page.getByRole("textbox", { name: "描述要做的修改" }).fill("改蓝")
    await page.getByRole("button", { name: "局部重画" }).click()
    await expect.poll(() => server.images.map(item => item.path)).toEqual(["/v1/images/generations", "/v1/images/edits"])
    if (mode === "reload") {
      const pending = JSON.stringify(await images(page))
      expect(pending).not.toContain(original)
      expect(pending).not.toContain("mask")
      await page.reload()
      await expect(page.getByText("正在取回图片")).toBeVisible()
    }
    json(server.images[1], result(edited))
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
    expect(server.chats).toHaveLength(2)
    await cleared(page, server)
  })
}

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

const preview = (page: Page) => page.getByRole("img", { name: "生成中的预览图" })
/** 画一张看得出内容的预览图。 */
const sketch = (page: Page) => page.evaluate(() => {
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
const frames = (draft: string) => [line({ type: "image_generation.partial_image", b64_json: draft }),
  line({ type: "image_generation.completed", b64_json: png, usage: answer.usage })]

for (const scenario of ["reconnect", "refresh"]) {
  test("预览帧只在内存展示，断线和刷新取回最终图 " + scenario, async ({ page, context, server }) => {
    const [first, end] = frames(await sketch(page))
    const draft = JSON.parse(first.slice(6)).b64_json
    await fixture(page, server, "preview")
    expect(JSON.parse(server.images[0].body)).toMatchObject({ stream: true, partial_images: 2 })
    server.images[0].res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" }).write(first)
    await expect(preview(page)).toHaveAttribute("src", "data:image/png;base64," + draft)
    await expect(picture(page)).toHaveCount(0)
    expect(await storedText(page)).not.toContain(draft)
    await shot(page, "v05/preview-" + scenario)
    if (scenario === "refresh") {
      await page.reload()
      await expect(preview(page)).toHaveAttribute("src", "data:image/png;base64," + draft)
    } else {
      await context.setOffline(true)
      await page.waitForTimeout(1500)
      await expect(preview(page)).toBeVisible()
      await context.setOffline(false)
    }
    server.images[0].res.end(end)
    await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
    await expect(preview(page)).toHaveCount(0)
    expect(server.images).toHaveLength(1)
    await cleared(page, server)
    expect(await storedText(page)).not.toContain(draft)
    if (scenario === "reconnect") {
      const backup = JSON.stringify(await exportAll(page))
      expect(backup).not.toContain(draft)
      expect(backup).toContain(png)
    }
  })
}

direct("没有后端的静态站点直连时，预览帧同样只在内存展示", async ({ page }) => {
  const [first, end] = frames(await sketch(page))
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
  await page.route(responses, route => route.fulfill(turn(++calls === 1 ? [draw] : "已经画好")))
  await page.route(site.apiBase + "/v1/images/generations", route => {
    expect(route.request().postDataJSON()).toMatchObject({ stream: true, partial_images: 2 })
    return route.fulfill({ status: 200, body: "" })
  })
  await setup(page, 390, "dark", "")
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, prompt)
  await expect(preview(page)).toBeVisible()
  await shot(page, "v05/preview-direct")
  await page.evaluate(() => window.dispatchEvent(new Event("test-final")))
  await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
  await expect(preview(page)).toHaveCount(0)
  await expect(page.getByText(/后台生成/)).toHaveCount(0)
})

test("渠道拒绝流式参数后以新编号重试，后续同模型不再发送预览参数", async ({ page, server }) => {
  const paths = await fixture(page, server, "retry")
  json(server.images[0], { error: { message: "不支持 stream" } }, 400)
  await expect.poll(() => server.images.length).toBe(2)
  finishImage(server, 1)
  await expect(page.getByText("已经画好")).toBeVisible()
  await page.getByRole("button", { name: "图片操作" }).click()
  await page.getByRole("menuitem", { name: "重新生成图片" }).click()
  await expect.poll(() => server.images.length).toBe(3)
  finishImage(server, 2)
  await expect(picture(page)).toHaveCount(2)
  const [first, second, third] = server.images.map(item => JSON.parse(item.body))
  expect(first).toEqual({ ...second, stream: true, partial_images: 2 })
  expect(second).not.toHaveProperty("stream")
  expect(second).not.toHaveProperty("partial_images")
  expect(third).toEqual(second)
  expect(new Set(paths.filter(path => path.startsWith("PUT ") && path.endsWith("kind=image"))).size).toBe(3)
  await cleared(page, server)
})

for (const red of [true, false]) test("多图已有一张落库，刷新后" + (red ? "再取回一张" : "其余都失败") + "，接着做时不会整批重画", async ({ page, server }) => {
  await fixture(page, server, "triplet")
  const local = await images(page)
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
    json(server.images.find(item => JSON.parse(item.body).prompt === color)!, data, status)
  }
  respond("绿", 200, { data: [{ b64_json: colors[1] }] })
  await expect(picture(page)).toHaveCount(1)
  // 画好的图片立即写入，不等正文每 5 秒一次的保存。
  await expect.poll(async () => JSON.stringify(await get()), { timeout: 2000 }).toContain(colors[1])
  await expect.poll(async () => (await images(page)).filter(item => item.image).length).toBe(1)
  await page.reload()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  if (red) respond("红", 200, { data: [{ b64_json: colors[0] }] })
  else respond("红", 429, { error: { message: "限流" } })
  respond("蓝", 500, { error: { message: "渠道出图失败 sk-test-hidden" } })
  // 三张都有了结果，任务自动接着做，不必确认。
  await expect(page.getByText("恢复后核对完成", { exact: true })).toBeVisible()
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
  // 离开前的那一版仍保留每张图的失败原因。
  await button(page, "上一个版本").click()
  await expect(page.getByText(/渠道出图失败/).first()).toBeVisible()
  await button(page, "下一个版本").click()
  expect(server.images).toHaveLength(3)
  expect(server.chats[2].body).toContain(red ? "img2" : "img1")
  expect(server.chats[2].body).toContain("渠道出图失败")
  expect(server.chats[2].body).not.toContain("sk-test-hidden")
  await expect(picture(page)).toHaveCount(red ? 2 : 1)
  await cleared(page, server)
})

test("本机取回记录写满，历史先保存后刷新，仍只记一次用量和一张图", async ({ page, server }) => {
  const paths = await fixture(page, server, "full-record")
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(value, key) {
      if (String(key).includes(":relay:") && value?.image) throw new DOMException("full", "QuotaExceededError")
      return put.call(this, value, key)
    }
  })
  finishImage(server)
  await waitForSavedReply(page, "已经画好")
  await expect(picture(page)).toHaveCount(1)
  const usage = async () => (await storage(page, "usage") ?? []).filter((u: { model: string }) => u.model === site.imageModel)
  expect(await usage()).toEqual([])
  await expect.poll(() => server.rows()[0]).toBe(1)
  await page.reload()
  await cleared(page, server)
  await thread(page).click()
  await expect(picture(page)).toHaveCount(1)
  await expect(page.getByText("已经画好", { exact: true })).toBeVisible()
  expect(await usage()).toMatchObject([{ output: 9, requests: 1 }])
  expect(server.images).toHaveLength(1)
  expect(paths.filter(path => path.startsWith("PUT ") && path.endsWith("kind=image"))).toHaveLength(1)
})

const answers = (page: Page) => page.locator("[data-answer]")
/** 提问后等上游开始回答。 */
async function converse(page: Page, server: Server, question = prompt) {
  server.answers.chat = () => start(server)
  const paths = watch(page)
  await setup(page, 1280, "light", "")
  await ask(page, question)
  await expect.poll(() => server.chats.length).toBe(1)
  return paths
}

test("生成中刷新，回到原对话接着显示，写完后清空后端和本机记录，全程只请求一次", async ({ page, server }) => {
  const paths = await converse(page, server)
  write(server, "第一段，")
  await expect(answers(page)).toHaveText("第一段，")
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  await expect(stop(page)).toBeVisible()
  await expect(answers(page)).toHaveText("第一段，")
  await expect(button(page, "重试")).toHaveCount(0)
  await shot(page, "v05/collecting")
  write(server, "第二段。")
  await expect(answers(page)).toHaveText("第一段，第二段。")
  finish(server)
  await expect(stop(page)).toHaveCount(0)
  await expect(collecting(page)).toHaveCount(0)
  await waitForSavedReply(page, "第一段，第二段。")
  await cleared(page, server)
  expect(server.chats).toHaveLength(1)
  expect(paths.filter(path => path.startsWith("PUT "))).toHaveLength(1)
  expect(await storage(page, "usage")).toMatchObject([{ requests: 1, input: 3, output: 5 }])
  // 取回不会触发别的模型请求，接着提问正常。
  server.answers.chat = target => respond(target, "接着回答")
  await ask(page, "继续")
  await waitForSavedReply(page, "接着回答")
  expect(server.chats).toHaveLength(2)
  expect(server.chats[1].body).toContain("第一段，第二段。")
})

test("关闭标签页后写完，重新打开直接显示完整回答", async ({ page, context, server }) => {
  await converse(page, server)
  write(server, "开头，")
  await expect(answers(page)).toHaveText("开头，")
  await page.close()
  write(server, "结尾。")
  finish(server)
  const again = await context.newPage()
  await again.goto("/")
  await expect(answers(again)).toHaveText("开头，结尾。")
  await expect(again.getByText(/回复未完成/)).toHaveCount(0)
  await cleared(again, server)
  expect(server.chats).toHaveLength(1)
})

/** 只留用户看得到和会发给模型的内容。编号、时间和运行时自己的记账不比较。界面单独读取来源，与正文的先后无关。 */
function visible({ message }: { message: { role: string; content: Part[]; status?: { type: string }; metadata: { custom: { [name: string]: unknown } } } }) {
  const { mode, effort } = message.metadata.custom
  return { role: message.role, status: message.status?.type, mode, effort, parts: message.content.filter(part => part.type !== "source").map(part => {
    if (part.type !== "data") return { type: part.type, text: part.text, tool: part.toolName, args: part.args, result: part.result }
    const { phase, requests, calls, steps, agents, uncertain, error } = part.data
    return { phase, requests, steps, agents, uncertain, error, calls: calls.map(({ name, phase, args, result }) => ({ name, phase, args, result })) }
  }), sources: message.content.filter(part => part.type === "source").map(({ url, title }) => ({ url, title })) }
}
type Task = { phase: string; requests: number; steps: unknown; agents: unknown; uncertain?: unknown; error?: unknown; calls: { [name: string]: unknown }[] }
type Part = { type: string; text?: string; toolName?: string; args?: unknown; result?: unknown; url?: string; title?: string; data: Task }

// 发布标准：同一段回答，全程开着和中途关掉网页，结果必须一样。
for (const task of [false, true]) {
  test(`全程开着与中途关掉网页，保存的问答、来源、用量和请求次数一致 ${task ? "工作任务" : "普通聊天"}`, async ({ context, server }) => {
    const link = { url: "https://example.org/price", title: "价目表" }
    const text = (delta: string) => line({ type: "response.output_text.delta", delta })
    const opening = line({ type: "response.reasoning_summary_text.delta", delta: "先核对价格。" }) + text("一共")
    const ending = text(" 25 元。") +
      line({ type: "response.output_text.annotation.added", annotation: { type: "url_citation", start_index: 0, end_index: 2, ...link } }) +
      line({ type: "response.completed", response: { usage: { input_tokens: 30, output_tokens: 12 } } })
    const results: object[] = []
    for (const leave of [false, true]) {
      const before = server.chats.length
      const rounds = task ? 2 : 1
      server.answers.chat = (target, count) => {
        if (task && count === before + 1) return respond(target, [call("calculate", "sum", { operation: "add", a: 10, b: 15 })])
        target.res.writeHead(200, { "content-type": "text/event-stream" }).write(opening)
      }
      let page = await context.newPage()
      await setup(page, 1280, "light", "")
      if (task) await effort(page, "中")
      await ask(page, prompt)
      await expect(answers(page)).toHaveText("一共")
      if (leave) await page.close()
      server.chats.at(-1)!.res.end(ending)
      if (leave) {
        page = await context.newPage()
        await page.goto("/")
      }
      await waitForSavedReply(page, "一共 25 元。")
      await cleared(page, server)
      expect(server.chats.length - before).toBe(rounds)
      const [thread] = await storage(page, "threads")
      const usage = (await storage(page, "usage")).filter((row: { threadId: string }) => row.threadId === thread.remoteId)
      const { messages, headId } = await storage(page, "messages:" + thread.remoteId)
      const ids = messages.map((item: { message: { id: string } }) => item.message.id)
      results.push({
        messages: messages.map(visible), order: messages.map((item: { parentId: string }) => ids.indexOf(item.parentId)), head: ids.indexOf(headId),
        usage: usage.map(({ model, requests, input, output, reasoning }: { [name: string]: unknown }) => ({ model, requests, input, output, reasoning })),
      })
      await page.close()
    }
    expect(results[1]).toEqual(results[0])
    expect(results[0]).toMatchObject({
      messages: [{ role: "user" }, { role: "assistant", status: "complete", sources: [link], parts: expect.arrayContaining([
        expect.objectContaining({ type: "text", text: "一共 25 元。" }),
        ...task ? [expect.objectContaining({ phase: "completed", requests: 2 }), expect.objectContaining({ tool: "calculate", result: "25" })]
          : [expect.objectContaining({ type: "reasoning", text: "先核对价格。" })],
      ]) }],
      order: [-1, 0], head: 1, usage: [{ requests: task ? 2 : 1, input: 30, output: 12 }],
    })
  })
}

test("旧版 HTTP 下连接已占满时，停止仍在 1 秒内送达，其他对话都能写完", async ({ page, server }) => {
  const streams = new Map<string, (typeof server.chats)[number]>()
  server.answers.chat = target => {
    const name = /对话[一二三]/.exec(JSON.stringify(JSON.parse(target.body).input.at(-1)))?.[0]
    if (!name) return respond(target, [triplet])
    streams.set(name, target)
    target.res.writeHead(200, { "content-type": "text/event-stream" }).write(line({ type: "response.output_text.delta", delta: name + "开头，" }))
  }
  await setup(page, 1280, "light", "")
  const fresh = () => page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "新对话" }).click()
  await ask(page, "对话一")
  await expect(answers(page)).toHaveText("对话一开头，")
  await fresh()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, prompt)
  // 一条对话加三张图，四个读取名额已经占满。
  await expect.poll(() => server.images.length).toBe(3)
  await fresh()
  await ask(page, "对话二")
  await expect.poll(() => streams.size).toBe(2)
  await thread(page).click()
  await stop(page).click()
  await expect.poll(() => server.images.filter(image => image.closed).length, { timeout: 1000 }).toBe(3)
  for (const name of ["对话一", "对话二"]) {
    streams.get(name)!.res.end(line({ type: "response.output_text.delta", delta: name + "写完。" }) + line({ type: "response.completed" }))
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name }).click()
    await expect(answers(page)).toHaveText(name + "开头，" + name + "写完。")
  }
  await cleared(page, server)
  expect(streams.size).toBe(2)
  expect(server.images).toHaveLength(3)
})

test("断网后恢复，从断开处接着显示，不重发", async ({ page, context, server }) => {
  const paths = await converse(page, server)
  write(server, "断网前，")
  await expect(answers(page)).toHaveText("断网前，")
  await context.setOffline(true)
  write(server, "断网中，")
  await page.waitForTimeout(1200)
  await expect(stop(page)).toBeVisible()
  await context.setOffline(false)
  await expect(answers(page)).toHaveText("断网前，断网中，")
  write(server, "恢复后。")
  finish(server)
  await waitForSavedReply(page, "断网前，断网中，恢复后。")
  await cleared(page, server)
  expect(paths.filter(path => path.startsWith("PUT "))).toHaveLength(1)
  expect(server.chats).toHaveLength(1)
})

test("iOS 在后台回收网络进程后，旧的消息通道失效，回答仍继续显示", async ({ page, server }) => {
  // 模拟失效：此前建立的 MessageChannel 都不再送达，之后新建的正常。
  await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage
    const ports = new Set<MessagePort>()
    const lost = new Set<MessagePort>()
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: [unknown]) {
      ports.add(this)
      if (!lost.has(this)) send.apply(this, args)
    }
    Object.assign(window, { loseChannels() { ports.forEach(port => lost.add(port)); return ports.size } })
  })
  await setup(page, 1280, "light", "")
  await ask(page, prompt)
  await expect.poll(() => server.chats.length).toBe(1)
  start(server)
  write(server, "失效前的内容。")
  await expect(page.getByText("失效前的内容。")).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { loseChannels(): number }).loseChannels())).toBeGreaterThan(0)
  write(server, "失效后的内容。")
  await expect(page.getByText("失效前的内容。失效后的内容。", { exact: true })).toBeVisible()
  finish(server)
  await waitForSavedReply(page, "失效前的内容。失效后的内容。")
  await expect(stop(page)).toHaveCount(0)
  expect(await page.evaluate(() => "setImmediate" in window)).toBe(false)
})

test("后端在生成中重启，保留已收到的内容并说明原因", async ({ page, server }) => {
  await converse(page, server)
  write(server, "重启前。")
  await expect(answers(page)).toHaveText("重启前。")
  await server.restart("SIGTERM")
  await expect(page.getByText(/后端.*重启|正在重启/).first()).toBeVisible({ timeout: 20_000 })
  await expect(answers(page)).toHaveText("重启前。")
  await expect.poll(() => server.rows()).toEqual([0, 0])
  expect(server.chats).toHaveLength(1)
})

test("用户停止时上游立即断开，记录全部清空", async ({ page, server }) => {
  await converse(page, server)
  write(server, "停止前")
  await expect(answers(page)).toHaveText("停止前")
  await stop(page).click()
  await expect.poll(() => server.chats[0].closed).toBe(true)
  await cleared(page, server)
  await expect(answers(page)).toHaveText("停止前")
})

for (const [width, color] of [[1280, "light"], [390, "dark"]] as const) {
  test("工作任务只显示思考中，可以展开看思考，正文出现后收起并显示用时，刷新后还在 " + width, async ({ page, server }) => {
    server.answers.chat = () => start(server)
    await setup(page, width, color, "")
    await effort(page, "中")
    await ask(page, prompt)
    await expect.poll(() => server.chats.length).toBe(1)
    const activity = page.locator("[data-slot=run-activity]")
    await expect(activity).toContainText("思考中")
    await expect(activity.getByRole("button")).toHaveCount(0)
    await shot(page, "v051/waiting-" + width)
    think(server, "**核对语气**\n\n先看称呼，")
    const toggle = activity.getByRole("button", { name: "思考中" })
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await toggle.click()
    think(server, "再看用词。")
    think(server, "**给出建议**\n\n换成更自然的说法。", 1)
    await expect(activity.getByText("先看称呼，再看用词。", { exact: true })).toBeVisible()
    await expect(activity.getByText("给出建议", { exact: true })).toBeVisible()
    // 等过原来出现提示的时间，确认没有多余的状态和按钮。
    await page.waitForTimeout(3500)
    await expect(page.getByText(/执行中|后台生成|取回/)).toHaveCount(0)
    await expect(button(page, "暂停任务")).toHaveCount(0)
    await expect(page.locator("[data-slot=message-queue]")).toHaveCount(0)
    await shot(page, "v051/thinking-" + width)
    await toggle.click()
    write(server, "可以这样说。")
    const done = activity.getByRole("button", { name: /^思考过程（\d+ 秒）$/ })
    await expect(done).toHaveAttribute("aria-expanded", "false")
    await expect(answers(page)).toHaveText("可以这样说。")
    finish(server)
    await waitForSavedReply(page, "可以这样说。")
    await cleared(page, server)
    await shot(page, "v051/done-" + width)
    await page.reload()
    if (width === 390) await button(page, "打开对话列表").click()
    await thread(page).click()
    await done.click()
    await expect(activity.getByText("先看称呼，再看用词。", { exact: true })).toBeVisible()
    await expect(activity.getByText("给出建议", { exact: true })).toBeVisible()
    await shot(page, "v051/saved-" + width)
    expect(server.chats).toHaveLength(1)
  })
}

for (const level of ["轻度", "中"]) {
  test("思考时关闭网页，回来仍显示思考中，取回后保留离开期间的思考 " + level, async ({ page, server }) => {
    server.answers.chat = () => start(server)
    await setup(page, 1280, "light", "")
    if (level === "中") await effort(page, level)
    await ask(page, prompt)
    await expect.poll(() => server.chats.length).toBe(1)
    think(server, "先想到的，")
    await expect(button(page, "思考中")).toBeVisible()
    await page.reload()
    await expect(stop(page)).toBeVisible()
    await expect(page.locator("[data-role=assistant]").getByText("思考中").first()).toBeVisible()
    await expect(page.getByText(/取回|已中断|后台生成/)).toHaveCount(0)
    await shot(page, "v051/return-" + (level === "中" ? "task" : "chat"))
    think(server, "离开后想到的。")
    write(server, "答复")
    finish(server)
    await waitForSavedReply(page, "答复")
    await button(page, "思考过程").click()
    await expect(page.getByText("先想到的，离开后想到的。", { exact: true })).toBeVisible()
    await cleared(page, server)
    expect(server.chats).toHaveLength(1)
  })
}

test("临时聊天只转发，不经过暂存，刷新后不留内容", async ({ page, server }) => {
  server.answers.chat = target => respond(target, "临时回答")
  const paths = watch(page)
  await setup(page, 1280, "light", "")
  await button(page, "临时聊天").click()
  await ask(page, prompt)
  await expect(answers(page)).toHaveText("临时回答")
  expect(paths).toEqual([])
  expect(await records(page)).toEqual([])
  expect(server.rows()).toEqual([0, 0])
})

async function effort(page: Page, name: string) {
  await page.getByRole("combobox", { name: /当前模型/ }).click()
  await page.getByRole("radio", { name, exact: true }).click()
  await page.keyboard.press("Escape")
}

test("普通聊天离开期间模型要求调用工具，保留内容并请用户重试，不自动重发", async ({ page, server }) => {
  await setup(page, 1280, "light", "")
  await ask(page, prompt)
  await expect.poll(() => server.chats.length).toBe(1)
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  respond(server.chats[0], [call("calculate", "next", { operation: "add", a: 1, b: 2 })])
  await expect(page.getByText(/关闭网页时工具还没执行完/)).toBeVisible()
  await cleared(page, server)
  expect(server.chats).toHaveLength(1)
  server.answers.chat = target => respond(target, "重试后答完")
  await button(page, "重试").click()
  await waitForSavedReply(page, "重试后答完")
})

test("工作任务关闭网页后写完最终答复，回来直接显示完成，不再请求模型", async ({ page, server }) => {
  server.answers.chat = (target, count) => count === 1 ? respond(target, [call("calculate", "sum", { operation: "add", a: 10, b: 15 })]) : start(server)
  await setup(page, 1280, "light", "")
  await effort(page, "中")
  await ask(page, prompt)
  await expect.poll(() => server.chats.length).toBe(2)
  write(server, "合计")
  await expect(answers(page)).toHaveText("合计")
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  await shot(page, "v05/collecting-task")
  write(server, " 25 元")
  finish(server)
  await waitForSavedReply(page, "合计 25 元")
  await expect(button(page, "从已保存步骤继续")).toHaveCount(0)
  await cleared(page, server)
  expect(server.chats).toHaveLength(2)
})

test("取回工作任务时可以停止，保留已收到的内容，之后可以继续提问", async ({ page, server }) => {
  server.answers.chat = (target, count) => count === 1 ? respond(target, [call("calculate", "sum", { operation: "add", a: 10, b: 15 })])
    : count === 2 ? start(server) : respond(target, "新的答复")
  await setup(page, 1280, "light", "")
  await effort(page, "中")
  await ask(page, prompt)
  await expect.poll(() => server.chats.length).toBe(2)
  write(server, "合计")
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  await expect(answers(page)).toHaveText("合计")
  await stop(page).click()
  await expect.poll(() => server.chats[1].closed).toBe(true)
  await expect(collecting(page)).toHaveCount(0)
  await expect(answers(page)).toHaveText("合计")
  await cleared(page, server)
  expect(server.chats).toHaveLength(2)
  await ask(page, "换个问题")
  await waitForSavedReply(page, "新的答复")
  expect(server.chats).toHaveLength(3)
})

for (const touch of [false, true]) test.describe("工作任务自动接着做", () => {
  test.use({ hasTouch: touch, isMobile: touch })
  test("工作任务离开期间模型要求调用工具，回来后自动接着做" + (touch ? "，触屏不弹出键盘" : ""), async ({ page, server }) => {
    server.answers.chat = (target, count) => {
      if (count === 1) return respond(target, [call("calculate", "sum", { operation: "add", a: 10, b: 15 })])
      if (count === 3) return respond(target, "两笔都已核对")
    }
    await setup(page, 1280, "light", "")
    await effort(page, "中")
    await ask(page, prompt)
    await expect.poll(() => server.chats.length).toBe(2)
    await page.reload()
    await expect(collecting(page)).toBeVisible()
    respond(server.chats[1], [call("calculate", "next", { operation: "add", a: 1, b: 2 })])
    await waitForSavedReply(page, "两笔都已核对")
    await expect(page.getByText("两笔都已核对", { exact: true })).toBeVisible()
    if (touch) await expect(page.locator("[data-chat-input]")).not.toBeFocused()
    else await expect(page.locator("[data-chat-input]")).toBeFocused()
    await cleared(page, server)
    expect(server.chats).toHaveLength(3)
  })
})

test("取回、刷新和切换版本不触发记忆、追问或摘要请求", async ({ page, server }) => {
  server.answers.chat = (target, count) => { if (count > 1) respond(target, "[]") }
  await setup(page, 1280, "light", "")
  for (const [category, name] of [["个性化", "记忆"], ["通用", "追问建议"]] as const) {
    if (category === "个性化") await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const settings = await selectCategory(page, category)
    await button(settings, name + "，停用").click()
    await page.getByRole("menuitemradio", { name: "开启" }).click()
  }
  await button(page.getByRole("dialog", { name: "设置", exact: true }), "关闭").click()
  await ask(page, prompt)
  await expect.poll(() => server.chats.length).toBe(1)
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  respond(server.chats[0], "取回的回答")
  await waitForSavedReply(page, "取回的回答")
  await cleared(page, server)
  await page.reload()
  await thread(page).click()
  await expect(answers(page)).toHaveText("取回的回答")
  await page.waitForTimeout(800)
  expect(server.chats).toHaveLength(1)
})

test("回答写不进本机时说明原因，腾出空间后点重试即可存好，不重新请求", async ({ page, server }) => {
  await converse(page, server)
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(value, key) {
      if (sessionStorage.getItem("full") && String(key).includes(":messages:")) throw new DOMException("full", "QuotaExceededError")
      return put.call(this, value, key)
    }
  })
  await page.evaluate(() => sessionStorage.setItem("full", "1"))
  await page.reload()
  await expect(collecting(page)).toBeVisible()
  write(server, "很长的回答")
  finish(server)
  await expect(page.getByText("回答还没存到本机。请清理存储空间后重试。")).toBeVisible()
  expect(server.rows()[0]).toBe(1)
  await page.evaluate(() => sessionStorage.removeItem("full"))
  await page.locator('[role="alert"]').filter({ hasText: "回答还没存到本机" }).getByRole("button", { name: "重试" }).click()
  await waitForSavedReply(page, "很长的回答")
  await cleared(page, server)
  expect(server.chats).toHaveLength(1)
})

test("图片列表打开时，后台取回的图片会自动出现", async ({ page, server }) => {
  await fixture(page, server, "gallery")
  await page.reload()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  await page.getByRole("button", { name: "图像", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "图像", exact: true })
  await expect(dialog.getByText("暂无图片")).toBeVisible()
  finishImage(server)
  await expect(dialog.getByRole("img", { name: "生成的图像" })).toHaveCount(1)
  await cleared(page, server)
})
