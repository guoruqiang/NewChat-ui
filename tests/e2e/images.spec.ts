import { expect, type Page, type Request } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { turn, useCompletions } from "./task-fixtures"
import { home, loginLink, reply, site, storage, test, waitForSavedReply } from "./mock-api"

const responses = site.apiBase + "/v1/responses"
const completions = site.apiBase + "/v1/chat/completions"
const generations = site.apiBase + "/v1/images/generations"
const edits = site.apiBase + "/v1/images/edits"
const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const prompt = "画一轮落日"
const draw = { type: "function_call", name: "generate_image", call_id: "draw", arguments: JSON.stringify({ prompt }) }
const edit = { type: "function_call", name: "edit_image", call_id: "edit",
  arguments: JSON.stringify({ prompt: "把天空改成蓝色", image_id: "img1" }) }

async function start(page: Page) {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
}

async function ask(page: Page, text: string) {
  const input = page.getByRole("textbox", { name: "输入问题" })
  await input.fill(text)
  await page.getByRole("button", { name: "发送", exact: true }).click()
}

async function settings(page: Page) {
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  return selectCategory(page, "模型")
}

const answer = (text: string) => ({ type: "message", content: [{ type: "output_text", text }] })

async function conversation(page: Page, ...outputs: object[]) {
  const requests: Request[] = []
  await page.route(responses, route => {
    requests.push(route.request())
    return route.fulfill({ json: { output: [outputs.shift()] } })
  })
  return requests
}

async function checkEdit(req: Request, expected: string, prompt = "把天空改成蓝色") {
  const type = req.headers()["content-type"]
  expect(type).toContain("multipart/form-data; boundary=")
  expect(req.headers().authorization).toBe("Bearer sk-browser-test")
  const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": type } }).formData()
  expect([...form.keys()]).toEqual(["model", "prompt", "stream", "partial_images", "image"])
  expect(form.get("model")).toBe("gpt-image-2.6-flare")
  expect(form.get("prompt")).toBe(prompt)
  const image = form.get("image") as File
  expect(image.type).toMatch(/^image\/(png|jpeg|webp)$/)
  expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(expected)
}

test("自动生成并展示图片，放大、下载、刷新后按编号编辑，续答不回传图片", async ({ page }) => {
  const params = { prompt, size: "1536x1024", quality: "medium", background: "opaque" }
  const requests = await conversation(page, { ...draw, arguments: JSON.stringify(params) },
    answer("落日画好了。"), edit, answer("已换成蓝天。"))
  await start(page)
  const sunset = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 480
    canvas.height = 320
    const ctx = canvas.getContext("2d")!
    const sky = ctx.createLinearGradient(0, 0, 0, 320)
    sky.addColorStop(0, "#555185")
    sky.addColorStop(0.76, "#ff946d")
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, 480, 320)
    ctx.fillStyle = "#ffda94"
    ctx.beginPath()
    ctx.arc(240, 196, 54, 0, 2 * Math.PI)
    ctx.fill()
    ctx.fillStyle = "#463661"
    ctx.fillRect(0, 216, 480, 104)
    return canvas.toDataURL()
  })
  const b64 = sunset.split(",")[1]
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(generations, async route => {
    await gate
    await route.fulfill({ json: { data: [{ b64_json: b64, url: "https://unused.example.test/never" }] } })
  })
  await page.route(edits, route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  const sent = page.waitForRequest(generations)
  await ask(page, prompt)
  try {
    await expect(page.getByText("正在生成图像")).toBeVisible()
    const req = await sent
    expect(req.method()).toBe("POST")
    expect(req.headers().authorization).toBe("Bearer sk-browser-test")
    expect(req.postDataJSON()).toEqual({ model: "gpt-image-2.6-flare", ...params, n: 1, stream: true, partial_images: 2 })
  } finally { release() }
  await expect(page.getByText("落日画好了。")).toBeVisible()
  await expect(page.getByText("正在生成图像")).toHaveCount(0)
  const image = page.getByRole("img", { name: "生成的图像" })
  await expect(image).toBeVisible()
  await expect(image).toHaveAttribute("src", sunset)
  const first = requests[0].postDataJSON()
  expect(first).not.toHaveProperty("tool_choice")
  expect(first.tools).toContainEqual(expect.objectContaining({ type: "function", name: "generate_image" }))
  expect(first.tools).not.toContainEqual(expect.objectContaining({ name: "edit_image" }))
  expect(requests[1].postDataJSON().input.at(-1)).toMatchObject({
    type: "function_call_output", call_id: "draw", output: expect.stringContaining("已生成 img1"),
  })
  await checkWidth(page)
  await page.screenshot({ path: "test-results/V/generated-1280.png", animations: "disabled" })
  await image.click()
  await expect(page.locator('[data-slot="image-zoom-content"]')).toBeVisible()
  await page.keyboard.press("Escape")
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "下载图片" }).click()
  expect((await download).suggestedFilename()).toMatch(/\.png$/)
  await waitForSavedReply(page, "落日画好了。")
  await page.reload()
  await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: prompt }).click()
  await expect(image).toHaveAttribute("src", sunset)
  const editing = page.waitForRequest(edits)
  await ask(page, "把刚才那张图的天空改成蓝色")
  await checkEdit(await editing, b64)
  await expect(page.getByText("已换成蓝天。")).toBeVisible()
  await expect(image).toHaveCount(2)
  expect(requests[2].postDataJSON().tools).toContainEqual(expect.objectContaining({
    name: "edit_image", description: expect.stringContaining("img1（生成）"),
  }))
  expect(requests[3].postDataJSON().input.at(-1).output).toContain("已生成 img2")
  expect(requests.map(req => req.postData()).join("")).not.toMatch(/base64|iVBORw0KGgo|image_generation/)
})

test("同一对话先生成再连续改图两次，第二次编辑上传上次修改后的图片", async ({ page }) => {
  const next = { ...edit, call_id: "edit2", arguments: JSON.stringify({ prompt: "再加星星", image_id: "img2" }) }
  const requests = await conversation(page, draw, answer("落日完成。"), edit, answer("蓝天完成。"), next, answer("星星已添加。"))
  await start(page)
  const blue = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "#3797ff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL().split(",")[1]
  })
  const images: Request[] = []
  await page.route(site.apiBase + "/v1/images/*", route => {
    images.push(route.request())
    return route.fulfill({ json: { data: [{ b64_json: images.length === 2 ? blue : png }] } })
  })
  await ask(page, prompt)
  await expect(page.getByText("落日完成。")).toBeVisible()
  await ask(page, "把天空改成蓝色")
  await expect(page.getByText("蓝天完成。")).toBeVisible()
  await ask(page, "在蓝天上再加星星")
  await expect(page.getByText("星星已添加。")).toBeVisible()
  expect(images.map(req => req.url())).toEqual([generations, edits, edits])
  await checkEdit(images[1], png)
  await checkEdit(images[2], blue, "再加星星")
  const tool = requests[4].postDataJSON().tools.find((item: { name: string }) => item.name === "edit_image")
  expect(tool.parameters.properties.image_id.enum).toEqual(["img1", "img2"])
  expect(requests[5].postDataJSON().input.at(-1).output).toContain("已生成 img3")
  expect(requests.map(req => req.postData()).join("")).not.toMatch(/base64|iVBORw0KGgo/)
  await expect(page.getByRole("img", { name: "生成的图像" })).toHaveCount(3)
})

test("关闭工作模式，手机编辑上传图片，引用绑定到用户附件，编辑后只回传结果和编号", async ({ page }) => {
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, features: { work: false } } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: "dark" })
  const requests = await conversation(page, edit, answer("编辑完成。"))
  await page.route(edits, route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  await start(page)
  const chosen = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "上传图片和文件" }).click()
  await (await chosen).setFiles({ name: "风景.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  await expect(page.locator(".aui-composer-attachments img").first()).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  const sent = page.waitForRequest(edits)
  await ask(page, "改成蓝天")
  await expect(page.getByText("编辑完成。")).toBeVisible()
  const initial = requests[0].postDataJSON()
  expect(initial).toMatchObject({ tool_choice: "required", tools: [
    { type: "function", name: "generate_image" },
    { type: "function", name: "edit_image", description: expect.stringContaining("img1（用户上传）"),
      parameters: { properties: { image_id: { enum: ["img1"] } } } },
  ] })
  const original = initial.input[0].content.find((part: { type: string }) => part.type === "input_image")
  await checkEdit(await sent, original.image_url.split(",")[1])
  expect(requests[1].postData()).not.toMatch(/base64|iVBORw0KGgo/)
  expect(requests[1].postDataJSON().input.at(-1).output).toContain("已生成 img2")
  await expect(page.getByRole("img", { name: "生成的图像" })).toBeVisible()
  await checkWidth(page)
  await page.screenshot({ path: "test-results/V/edit-390.png", animations: "disabled" })
})

for (const status of [403, 503]) {
  test("图像生成失败 " + status + " 提示不可用并正常续答", async ({ page }) => {
    const requests = await conversation(page, draw, answer("我可以先描述画面。"))
    await page.route(generations, route => route.fulfill({ status, json: { error: { message: "渠道繁忙" } } }))
    await start(page)
    await ask(page, prompt)
    await expect(page.getByText(new RegExp("^图像生成不可用：HTTP " + status + " "))).toBeVisible()
    await expect(page.getByText("我可以先描述画面。")).toBeVisible()
    await expect(page.getByText("正在生成图像")).toHaveCount(0)
    const body = requests[1].postDataJSON()
    expect(body.input.at(-1).output).toContain("HTTP " + status)
    expect(body.tools.some((tool: { name: string }) => tool.name === "generate_image")).toBe(status === 503)
    expect(requests[1].postData()).not.toContain("渠道内部信息")
  })
}

test("图像接口 401 结束登录并恢复草稿", async ({ page }) => {
  const requests = await conversation(page, draw)
  await page.route(generations, route => route.fulfill({ status: 401, json: {} }))
  await start(page)
  await ask(page, prompt)
  await expect(page.getByRole("alert")).toContainText("登录已失效")
  await expect(page.getByRole("textbox", { name: "输入问题" })).toHaveValue(prompt)
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
})

for (const saved of [true, false]) {
  test(saved ? "下载远程图像后随消息保存到本机" : "远程图片下载失败时直接预览，刷新后只保留未保存提示", async ({ page }) => {
    const url = site.apiBase + "/cdn/image.png?signature=temporary"
    const requests = await conversation(page, draw, answer("输出完成。"))
    const downloads: Request[] = []
    await page.route(generations, route => route.fulfill({ json: { data: [{ url }] } }))
    await page.route(url, route => {
      const req = route.request()
      downloads.push(req)
      return !saved && req.resourceType() === "fetch" ? route.fulfill({ status: 403 }) :
        route.fulfill({ body: Buffer.from(png, "base64"), contentType: "image/png" })
    })
    await start(page)
    await ask(page, prompt)
    await expect(page.getByText("输出完成。")).toBeVisible()
    const image = page.getByRole("img", { name: "生成的图像" })
    const notice = page.getByText("图片未保存到本机")
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute("src", saved ? "data:image/png;base64," + png : url)
    await expect(notice).toHaveCount(saved ? 0 : 1)
    await image.click()
    await expect(page.getByRole("button", { name: "编辑区域" })).toHaveCount(saved ? 1 : 0)
    await page.getByRole("button", { name: "关闭图片预览" }).click()
    expect(downloads[0].resourceType()).toBe("fetch")
    for (const download of downloads) {
      expect(download.headers()).not.toHaveProperty("authorization")
      expect(download.headers()).not.toHaveProperty("referer")
    }
    expect(requests[1].postData()).not.toMatch(/temporary|base64|iVBORw0KGgo/)
    await waitForSavedReply(page, "输出完成。")
    // 预览图由浏览器加载，同一个地址可能请求不止一次。只要求下载只尝试一次，刷新后不再请求这个地址。
    const count = downloads.length
    expect(downloads.filter(download => download.resourceType() === "fetch")).toHaveLength(1)
    if (saved) expect(count).toBe(1)
    await page.reload()
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: prompt }).click()
    await expect(page.getByText("输出完成。")).toBeVisible()
    await expect(image).toHaveCount(saved ? 1 : 0)
    await expect(notice).toHaveCount(saved ? 0 : 1)
    expect(downloads).toHaveLength(count)
  })
}

test("兼容接口自动生图，图像模型按账号记忆，清空后沿用站点配置", async ({ page }) => {
  const requests: Request[] = []
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, imageModel: "site-image", features: { imagePreview: false } } }))
  await page.route(completions, route => {
    requests.push(route.request())
    const fn = { name: draw.name, arguments: draw.arguments }
    const choice = requests.length % 2
      ? { message: { tool_calls: [{ id: "c", type: "function", function: fn }] }, finish_reason: "tool_calls" }
      : { message: { content: "已完成绘图。" }, finish_reason: "stop" }
    return route.fulfill({ json: { choices: [choice] } })
  })
  await page.route(generations, route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  await start(page)
  const dialog = await settings(page)
  const model = dialog.getByRole("textbox", { name: "图像模型" })
  await expect(model).toHaveAttribute("placeholder", "site-image")
  await model.fill("custom-image")
  await checkWidth(page)
  await page.screenshot({ path: "test-results/V/settings-1280.png", animations: "disabled" })
  await dialog.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  await dialog.getByLabel("对话接口").selectOption("chat")
  await dialog.getByRole("button", { name: "保存模型" }).click()
  await expect(model).toBeVisible()
  await page.reload()
  const sent = page.waitForRequest(generations)
  await ask(page, prompt)
  await expect(page.getByText("已完成绘图。")).toBeVisible()
  expect((await sent).postDataJSON()).toEqual({ model: "custom-image", prompt, n: 1, size: "auto", quality: "auto" })
  expect(requests[0].postDataJSON().tools).toContainEqual({
    type: "function", function: expect.objectContaining({ name: "generate_image" }),
  })
  expect(requests[0].postDataJSON()).not.toHaveProperty("tool_choice")
  expect(requests[1].postDataJSON().messages.at(-1)).toMatchObject({
    role: "tool", tool_call_id: "c", content: expect.stringContaining("已生成 img1"),
  })
  expect(requests[1].postData()).not.toContain(png)
  await expect(page.getByRole("img", { name: "生成的图像" })).toBeVisible()
  await page.goto(loginLink("sk-browser-other"))
  await page.reload()
  await settings(page)
  await expect(model).toHaveValue("")
  await page.goto(home)
  await page.reload()
  await settings(page)
  await expect(model).toHaveValue("custom-image")
  await model.fill("")
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  const fallback = page.waitForRequest(generations)
  await ask(page, prompt)
  await expect(page.getByText("已完成绘图。").last()).toBeVisible()
  expect((await fallback).postDataJSON().model).toBe("site-image")
})

test("有原图时关闭总开关同时隐藏生成和编辑函数", async ({ page, api }) => {
  await start(page)
  const dialog = await settings(page)
  await dialog.getByRole("switch", { name: "图像生成" }).click()
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  const chosen = page.waitForEvent("filechooser")
  const menu = await openComposerMenu(page)
  await expect(menu.getByText("创建图像", { exact: true })).toHaveCount(0)
  await menu.getByRole("menuitem", { name: "上传图片和文件" }).click()
  await (await chosen).setFiles({ name: "图片.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  await expect(page.locator(".aui-composer-attachments img").first()).toBeVisible()
  await ask(page, "说明图片")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0]).tools.map((fn: { name: string }) => fn.name)).toEqual(["web_run", "calculate", "count_text"])
})

test("关闭工作模式，模型保留 web.run 名称时，指定生图后直接追问改图，自动工具和续答不冲突", async ({ page }) => {
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, features: { work: false } } }))
  const requests: Request[] = []
  const outputs = [draw, answer("已画好。"), edit, answer("颜色已更新。")]
  await page.route(responses, route => {
    const req = route.request()
    requests.push(req)
    const body = req.postDataJSON()
    const reserved = body.tools.some((tool: { name: string; type: string }) =>
      tool.name === "web.run" || (tool.name === "web" && tool.type === "namespace"))
    if (reserved) return route.fulfill({ status: 400, json: { error: {
      message: "Invalid Value: 'tools'. Function 'web.run' is reserved for use by this model and must match the configured schema.",
    } } })
    return route.fulfill({ json: { output: [outputs.shift()] } })
  })
  const images: Request[] = []
  await page.route(site.apiBase + "/v1/images/*", route => {
    images.push(route.request())
    return route.fulfill({ json: { data: [{ b64_json: png }] } })
  })
  await start(page)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  await ask(page, prompt)
  await expect(page.getByText("已画好。")).toBeVisible()
  await ask(page, "把刚才的天空改成蓝色，落日保持原样")
  await expect(page.getByText("颜色已更新。")).toBeVisible()
  expect(images.map(req => req.url())).toEqual([generations, edits])
  await checkEdit(images[1], png)
  expect(requests).toHaveLength(4)
  expect(requests[0].postDataJSON().tool_choice).toBe("required")
  for (const req of requests.slice(1)) {
    const body = req.postDataJSON()
    expect(body).not.toHaveProperty("tool_choice")
    expect(body.tools).toContainEqual(expect.objectContaining({ type: "function", name: "web_run" }))
    expect(body.tools).toContainEqual(expect.objectContaining({ type: "function", name: "edit_image" }))
    expect(req.postData()).not.toContain(png)
  }
  await expect(page.getByRole("img", { name: "生成的图像" })).toHaveCount(2)
})

test("生图与无蒙版编辑按各自模型逐请求计量，缺少用量仅计次数", async ({ page }) => {
  const turns = [draw, answer("落日完成。"), edit, answer("蓝天完成。")]
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().url())
    return route.fulfill({ json: { output: [turns.shift()], usage: { input_tokens: 3, output_tokens: 2 } } })
  })
  await page.route(generations, route => {
    calls.push(route.request().url())
    return route.fulfill({ json: { data: [{ b64_json: png }], usage: { input_tokens: 25, output_tokens: 40 } } })
  })
  await page.route(edits, route => {
    calls.push(route.request().url())
    return route.fulfill({ json: { data: [{ b64_json: png }] } })
  })
  await start(page)
  await ask(page, prompt)
  await expect(page.getByText("落日完成。")).toBeVisible()
  await ask(page, "天空改蓝")
  await expect(page.getByText("蓝天完成。")).toBeVisible()
  expect(calls).toEqual([responses, generations, responses, responses, edits, responses])
  await expect.poll(() => storage(page, "usage")).toMatchObject([
    { model: site.defaultModel, requests: 4, input: 12, output: 8 },
    { model: site.imageModel, requests: 2, input: 25, output: 40 },
  ])
  const [text, image] = await storage(page, "usage")
  expect(text.threadId).toBeTruthy()
  expect(image.threadId).toBe(text.threadId)
})

for (const protocol of ["responses", "chat"] as const) {
  test("工作模式按实际模型记一次生图用量和前后两次文本用量 " + protocol, async ({ page }) => {
    const endpoint = protocol === "chat" ? completions : responses
    const calls: string[] = []
    await page.route(endpoint, route => {
      calls.push(route.request().url())
      expect(route.request().postData()).toContain("update_plan")
      const { json } = turn(protocol, calls.length === 1 ? [draw] : "工作生图完成。")
      return route.fulfill({ json: { ...json, usage: { input_tokens: 3, output_tokens: 2 } } })
    })
    await page.route(generations, route => {
      calls.push(route.request().url())
      return route.fulfill({ json: { data: [{ b64_json: png }], usage: { input_tokens: 25, output_tokens: 40 } } })
    })
    await start(page)
    if (protocol === "chat") await useCompletions(page)
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, prompt)
    await expect(page.getByText("工作生图完成。")).toBeVisible()
    await expect(page.getByRole("img", { name: "生成的图像" })).toBeVisible()
    expect(calls).toEqual([endpoint, generations, endpoint])
    await expect.poll(() => storage(page, "usage")).toMatchObject([
      { model: site.defaultModel, requests: 2, input: 6, output: 4 },
      { model: site.imageModel, requests: 1, input: 25, output: 40 },
    ])
  })
}

test("普通聊天按要求生成 SVG，清理后可下载、刷新并查看", async ({ page }) => {
  await conversation(page, { ...draw, arguments: JSON.stringify({ prompt: "蓝色圆", format: "svg" }) }, answer("矢量图完成"))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><script>bad()</script><circle fill="blue" cx="32" cy="32" r="25"/><text>图</text></svg>'
  await page.route(generations, route => route.fulfill({ json: { data: [{ b64_json: Buffer.from(svg).toString("base64") }] } }))
  await start(page)
  const sent = page.waitForRequest(generations)
  await ask(page, "生成 SVG")
  expect((await sent).postDataJSON()).toMatchObject({ n: 1, output_format: "svg" })
  const image = page.getByRole("img", { name: "生成的图像" })
  await expect(image).toBeVisible()
  const src = await image.getAttribute("src")
  expect(src).toMatch(/^data:image\/svg\+xml;base64,/)
  expect(Buffer.from(src!.split(",")[1], "base64").toString()).not.toContain("bad")
  const file = page.waitForEvent("download")
  await page.getByRole("button", { name: "下载图片" }).click()
  expect((await file).suggestedFilename()).toMatch(/\.svg$/)
  await waitForSavedReply(page, "矢量图完成")
  await page.reload()
  await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "生成 SVG" }).click()
  await expect(image).toHaveAttribute("src", src!)
})
