import { expect, type Page } from "@playwright/test"
import { openComposerMenu, selectCategory } from "./controls"
import { home, loginLink, site, storage, test, waitForSavedReply } from "./mock-api"
import { ask, call, calculate, completions, latch, responses, setup, shot, turn, useCompletions } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const generate = call("generate_image", "draw", { prompt: "一只猫" })
const edit = (id: string) => call("edit_image", id, { image_id: "img1", prompt: "改为蓝色" })
async function enable(page: Page) {
  const item = (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" })
  await expect(item).not.toBeChecked()
  await item.click()
  await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
}

for (const protocol of ["responses", "chat"] as const) {
  test("生图模式连续改图、看图和取消 " + protocol, async ({ page }) => {
    const chat = protocol === "chat"
    const actions = ["纯文字回答", [generate], [calculate], "画好了", [edit("e1")], "第一处改好了",
      [call("view_image", "v1", { image_id: "img1" })], [edit("e2")], "第二处改好了", "普通回答"]
    const bodies: string[] = []
    const uploads: string[] = []
    await page.route(chat ? completions : responses, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn(protocol, actions.shift()!))
    })
    await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
    await setup(page, chat ? 390 : 1280, chat ? "dark" : "light", "")
    if (chat) await useCompletions(page)
    const second = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
    await page.route(site.apiBase + "/v1/images/edits", async route => {
      const req = route.request()
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData()
      uploads.push(Buffer.from(await (form.get("image") as File).arrayBuffer()).toString("base64"))
      return route.fulfill({ json: { data: [{ b64_json: second }] } })
    })
    await enable(page)
    for (const [text, reply] of [["什么是水彩", "纯文字回答"], ["画一只猫", "画好了"], ["改第 1 张", "第一处改好了"]] as const) {
      await ask(page, text)
      await expect(page.getByText(reply, { exact: true }).last()).toBeVisible()
      await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
    }
    expect(bodies).toHaveLength(6)
    expect(bodies[0]).toContain("不要在回答里自己写 SVG 代码")
    expect(bodies[0]).not.toMatch(/tool_choice|spawn_agent|write_file|run_code|chart 代码块/)
    expect(bodies[2]).toContain("data:image/webp;base64,")
    expect(bodies[3]).not.toContain("base64,")
    expect(bodies[4]).toContain("［已生成 img1：一只猫］")
    expect(bodies[4]).not.toContain("base64,")
    await waitForSavedReply(page, "第一处改好了")
    await page.reload()
    if (chat) await page.getByRole("button", { name: "打开对话列表" }).first().click()
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "什么是水彩" }).click()
    await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
    await ask(page, "看看第一张，再改第一张")
    await expect(page.getByText("第二处改好了", { exact: true }).last()).toBeVisible()
    expect(uploads).toEqual([png, png])
    expect(bodies[6]).toContain("view_image")
    expect(bodies[7]).toContain("img1 的画面")
    expect(bodies[7]).toContain("data:image/webp;base64,")
    expect(bodies[8].match(/data:image\/webp;base64,/g)).toHaveLength(1)
    await expect(page.getByRole("img", { name: "生成的图像" })).toHaveCount(3)
    await shot(page, "v04/agent-" + protocol)
    await page.getByRole("button", { name: "关闭创建图像" }).click()
    await ask(page, "继续聊天")
    await expect(page.getByText("普通回答", { exact: true })).toBeVisible()
    expect(bodies.at(-1)).not.toMatch(/view_image|update_plan|base64,/)
    expect(actions).toEqual([])
  })
}

test("一次五张乱序完成，单张失败、逐张显示、按显示顺序上传多参考图，分别计量", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await enable(page)
  const colors = await page.evaluate(() => Array.from({ length: 5 }, (_, n) => {
    const canvas = document.createElement("canvas")
    const pen = canvas.getContext("2d")!
    pen.fillStyle = ["red", "blue", "green", "yellow", "orange"][n]
    pen.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL().split(",")[1]
  }))
  const prompts = colors.map((_, i) => ({ prompt: "色块" + (i + 1) }))
  const actions = [[call("generate_images", "many", { images: prompts })], "四张完成",
    [call("edit_image", "combine", { image_id: "img2", reference_ids: ["img1", "img4"],
      size: "1536x1024", quality: "medium", background: "opaque", format: "png", prompt: "合成" })], "合成完成"]
  const bodies: string[] = []
  await page.route(responses, route => {
    bodies.push(route.request().postData()!)
    return route.fulfill(turn("responses", actions.shift()!))
  })
  const pending = new Map<string, () => void>()
  let active = 0, peak = 0
  await page.route(site.apiBase + "/v1/images/generations", async route => {
    const { prompt } = route.request().postDataJSON()
    peak = Math.max(peak, ++active)
    await new Promise<void>(resolve => { pending.set(prompt, resolve) })
    active--
    return prompt === "色块2" ? route.fulfill({ status: 429, json: { error: { message: "请稍后" } } })
      : route.fulfill({ json: { data: [{ b64_json: colors[Number(prompt.slice(-1)) - 1] }], usage: { output_tokens: 5 } } })
  })
  const edits = site.apiBase + "/v1/images/edits"
  await page.route(edits, route => route.fulfill({ json: { data: [{ b64_json: png }], usage: { output_tokens: 10 } } }))
  await ask(page, "画五个色块")
  const pictures = page.getByRole("img", { name: "生成的图像" })
  await expect.poll(() => pending.size).toBe(3)
  pending.get("色块3")!()
  await expect(pictures).toHaveCount(1)
  await expect.poll(() => pending.size).toBe(4)
  pending.get("色块2")!()
  await expect.poll(() => pending.size).toBe(5)
  for (const [n, count] of [[5, 2], [1, 3], [4, 4]]) {
    pending.get("色块" + n)!()
    await expect(pictures).toHaveCount(count)
  }
  await expect(page.getByText("四张完成", { exact: true })).toBeVisible()
  expect(peak).toBe(3)
  expect(await pictures.evaluateAll(els => els.map(el => el.getAttribute("src")?.split(",")[1]))).toEqual([colors[2], colors[4], colors[0], colors[3]])
  const output = JSON.parse(JSON.parse(bodies[1]).input.find((item: { type: string }) => item.type === "function_call_output").output)
  expect(output.ok).toBe(true)
  expect(JSON.parse(output.output)[1]).toMatchObject({ index: 2, error: expect.stringMatching(/HTTP 429.*请稍后/) })
  const sent = page.waitForRequest(edits)
  await ask(page, "以第二张为主，加入第一、四张")
  const req = await sent
  const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData()
  const originals = await Promise.all((form.getAll("image[]") as File[]).map(async file => Buffer.from(await file.arrayBuffer()).toString("base64")))
  expect(originals).toEqual([colors[4], colors[2], colors[3]])
  expect(["size", "quality", "background", "output_format"].map(k => form.get(k))).toEqual(["1536x1024", "medium", "opaque", "png"])
  await expect(page.getByText("合成完成", { exact: true })).toBeVisible()
  expect((await storage(page, "usage")).filter((u: { model: string }) => u.model === "gpt-image-2.6-flare")).toMatchObject([{ requests: 6, output: 30 }])
})

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
const panel = (page: Page) => button(page, "图像设置")
const select = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true })
async function choose(page: Page, field: string, name: string) {
  await select(page, field).click()
  await page.getByRole("option", { name, exact: true }).click()
  // 等上一个选择框的退场动画结束，避免把键盘操作交给旧列表。
  await expect(page.getByRole("listbox")).toHaveCount(0)
}

for (const width of [1280, 390]) {
  test("生图参数面板键盘操作、模型能力、刷新和账号隔离 " + width, async ({ page }) => {
    await setup(page, width, width === 390 ? "dark" : "light", "")
    await enable(page)
    await panel(page).press("Enter")
    await choose(page, "格式", "SVG")
    await choose(page, "比例", "16:9")
    await choose(page, "清晰度", "4K")
    await choose(page, "质量", "最高")
    await page.mouse.move(0, 0)
    await select(page, "张数").press("Enter")
    await expect(page.getByRole("option", { name: "自动", exact: true })).toBeFocused()
    await page.keyboard.press("End")
    await expect(page.getByRole("option", { name: "× 8" })).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(select(page, "张数")).toContainText("8")
    await shot(page, "v04/options-" + width)
    await page.keyboard.press("Escape")
    await expect(panel(page)).toHaveText("创建图像 · SVG · 16:9 · 4K · 最高 · × 8")
    await page.reload()
    await enable(page)
    await expect(panel(page)).toContainText("SVG · 16:9")
    async function setModel(value: string) {
      await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
      const dialog = await selectCategory(page, "模型")
      await dialog.getByRole("textbox", { name: "图像模型" }).fill(value)
      await dialog.getByRole("button", { name: "关闭", exact: true }).click()
    }
    await setModel("gpt-image-1")
    await expect(panel(page)).toHaveText("创建图像 · × 8")
    await panel(page).click()
    await expect(select(page, "清晰度")).toHaveCount(0)
    await select(page, "格式").click()
    await expect(page.getByRole("option", { name: "SVG" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")
    await setModel("")
    await expect(panel(page)).toContainText("SVG · 16:9")
    await page.goto(loginLink("sk-browser-other"))
    await page.reload()
    await enable(page)
    await expect(panel(page)).toHaveText("创建图像")
    await page.goto(home)
    await page.reload()
    await enable(page)
    await expect(panel(page)).toContainText("SVG · 16:9")
    await panel(page).click()
    await button(page, "恢复自动").click()
    await expect(panel(page)).toHaveText("创建图像")
  })
}

test("生图参数在发送时确定，运行中修改只影响下一问，重试沿用旧参数", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await enable(page)
  const gate = latch()
  let round = 0
  const bodies: object[] = []
  await page.route(responses, async route => {
    round++
    if (round === 1) await gate.ready
    return route.fulfill(turn("responses", round % 2 ? [call("generate_image", "paint", {
      prompt: "水彩画", size: "1024x1024", quality: "low", format: "jpeg" })] : "完成" + round))
  })
  await page.route(site.apiBase + "/v1/images/generations", route => {
    bodies.push(route.request().postDataJSON())
    return route.fulfill({ json: { data: [{ b64_json: png }] } })
  })
  await panel(page).click()
  await choose(page, "格式", "PNG")
  await choose(page, "比例", "16:9")
  await choose(page, "质量", "高")
  await page.keyboard.press("Escape")
  await ask(page, "画水彩画")
  await expect.poll(() => round).toBe(1)
  await panel(page).click()
  await button(page, "恢复自动").click()
  await page.keyboard.press("Escape")
  gate.release()
  await waitForSavedReply(page, "完成2")
  await button(page, "重新生成").last().click()
  await waitForSavedReply(page, "完成4")
  await ask(page, "再来一张")
  await waitForSavedReply(page, "完成6")
  expect(bodies).toHaveLength(3)
  expect(bodies[0]).toMatchObject({ output_format: "png", size: "1664x928", quality: "high" })
  expect(bodies[1]).toEqual(bodies[0])
  expect(bodies[2]).toMatchObject({ output_format: "jpeg", size: "1024x1024", quality: "low" })
})

test("图片菜单沿用原始参数、参考图和模型，改比例、下载与继续修改", async ({ page }) => {
  await setup(page, 1280, "light", "")
  const chats: string[] = []
  const generations: object[] = []
  const edits: FormData[] = []
  await page.route(responses, async route => {
    chats.push(route.request().postData()!)
    return route.fulfill(turn("responses", chats.length === 1 ? [generate] : "成功" + chats.length))
  })
  await page.route(site.apiBase + "/v1/images/generations", route => {
    generations.push(route.request().postDataJSON())
    return route.fulfill({ json: { data: [{ b64_json: png }] } })
  })
  await page.route(site.apiBase + "/v1/images/edits", async route => {
    const req = route.request()
    edits.push(await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData())
    return route.fulfill({ json: { data: [{ b64_json: png }] } })
  })
  await ask(page, "画一只猫")
  await waitForSavedReply(page, "成功2")
  const buttons = button(page, "图片操作")
  await buttons.first().click()
  await menu(page, "重新生成图片").click()
  await expect(buttons).toHaveCount(2)
  expect(generations).toHaveLength(2)
  expect(generations[0]).toEqual(generations[1])
  await buttons.first().click()
  await menu(page, "换比例").hover()
  await menu(page, "16:9").click()
  await expect(buttons).toHaveCount(3)
  await buttons.last().click()
  await menu(page, "重新生成图片").click()
  await expect(buttons).toHaveCount(4)
  expect(edits).toHaveLength(2)
  for (const form of edits) {
    expect(form.get("size")).toBe("1664x928")
    expect(form.get("prompt")).toBe("一只猫")
    expect(Buffer.from(await (form.get("image") as File).arrayBuffer()).toString("base64")).toBe(png)
  }
  for (const type of ["JPEG", "WebP", "PNG"]) {
    // 上一个菜单还在退场时会同时匹配到两个菜单。
    await expect(page.getByRole("menu")).toHaveCount(0)
    await buttons.first().click()
    await menu(page, "下载为").hover()
    const download = page.waitForEvent("download")
    await menu(page, type).click()
    expect((await download).suggestedFilename().split(".").pop()).toBe(type === "JPEG" ? "jpg" : type.toLowerCase())
  }
  expect(chats).toHaveLength(2)
  expect(generations).toHaveLength(2)
  expect(edits).toHaveLength(2)
  for (const i of [0, 1]) {
    await buttons.nth(i).click()
    await menu(page, "继续修改").click()
    await expect(page.getByRole("img", { name: "待修改的图片" })).toBeVisible()
    if (!i) await button(page, "移除参考图").click()
  }
  await ask(page, "修改这张")
  await waitForSavedReply(page, "成功3")
  expect(chats[2]).toContain("用户指定要修改的图片是 img2。")
  await expect(button(page, "移除参考图")).toHaveCount(0)
})

test("浏览器不能编码 WebP 时不显示该下载格式", async ({ page }) => {
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toDataURL
    HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
      return encode.call(this, type === "image/webp" ? "image/png" : type, quality)
    }
  })
  await setup(page, 1280, "light", "")
  const actions = [[generate], "画好了"]
  await page.route(responses, route => route.fulfill(turn("responses", actions.shift()!)))
  await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  await ask(page, "画一只猫")
  await waitForSavedReply(page, "画好了")
  await button(page, "图片操作").click()
  await menu(page, "下载为").hover()
  await expect(menu(page, "JPEG")).toBeVisible()
  await expect(menu(page, "PNG")).toBeVisible()
  await expect(menu(page, "WebP")).toHaveCount(0)
})

test("GIF 帧参数与第一帧改图，保留原格式、隐藏框选、界面标注", async ({ page }) => {
  // 本地测试用的两帧纯色 GIF，第一帧红色，第二帧蓝色。
  const gif = "R0lGODlhIAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABQAAACwAAAAAIAAQAAAIJwABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjxADAgAh+QQBBQABACwAAAAAIAAQAIEAAP8AAAAAAAAAAAAIJwABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjxADAgA7"
  await setup(page, 390, "light", "")
  const actions = [[generate], "已生成动画", [edit("gif-edit")], "已修改动画"]
  await page.route(responses, route => route.fulfill(turn("responses", actions.shift()!)))
  const result = { json: { data: [{ b64_json: gif }] } }
  await page.route(site.apiBase + "/v1/images/*", route => route.fulfill(result))
  await enable(page)
  await panel(page).click()
  await choose(page, "格式", "GIF")
  await expect(select(page, "帧数").locator('[data-slot="select-value"]')).toHaveText("9")
  const ms = page.getByRole("spinbutton", { name: "每帧时长（毫秒）" })
  await expect(ms).toHaveValue("200")
  await choose(page, "帧数", "16")
  await ms.fill("147")
  await ms.press("Enter")
  await expect(ms).toHaveValue("150")
  await shot(page, "v04/gif-390")
  await page.keyboard.press("Escape")
  const sent = page.waitForRequest(site.apiBase + "/v1/images/generations")
  await ask(page, "做成动图")
  expect((await sent).postDataJSON()).toEqual({ frame_count: 16, frame_duration_ms: 150, output_format: "gif", model: site.imageModel,
    prompt: "一只猫", n: 1, size: "auto", quality: "auto" })
  await waitForSavedReply(page, "已生成动画")
  const image = page.getByRole("img", { name: "生成的图像" })
  await expect(image).toHaveAttribute("src", "data:image/gif;base64," + gif)
  await image.click()
  await expect(button(page, "编辑区域")).toHaveCount(0)
  await expect(page.getByText("修改 GIF 时仅使用第一帧，无法框选重画。")).toBeVisible()
  await page.keyboard.press("Escape")
  const modified = page.waitForRequest(site.apiBase + "/v1/images/edits")
  await ask(page, "改为蓝色")
  const req = await modified
  const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData()
  expect(form.has("stream") || form.has("partial_images")).toBe(false)
  expect([form.get("output_format"), form.get("frame_count"), form.get("frame_duration_ms")]).toEqual(["gif", "16", "150"])
  const file = form.get("image") as File
  expect(file.type).toBe("image/png")
  const first = await page.evaluate(async b64 => {
    const picture = new Image()
    picture.src = "data:image/png;base64," + b64
    await picture.decode()
    const ctx = document.createElement("canvas").getContext("2d")!
    ctx.drawImage(picture, 0, 0)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  }, Buffer.from(await file.arrayBuffer()).toString("base64"))
  expect(first).toEqual([255, 0, 0, 255])
  await waitForSavedReply(page, "已修改动画")
  await expect(image).toHaveCount(2)
})

test("通用设置关闭预览后刷新仍保留，生成和编辑均恢复原请求", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  await settings.getByRole("button", { name: "生成时预览图像，开启" }).click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await expect(settings.getByRole("button", { name: "生成时预览图像，停用" })).toBeVisible()
  await page.reload()
  const actions = [[generate], "完成一", [edit("again")], "完成二"]
  await page.route(responses, route => route.fulfill(turn("responses", actions.shift()!)))
  await page.route(site.apiBase + "/v1/images/*", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  const sent = page.waitForRequest(site.apiBase + "/v1/images/generations")
  await ask(page, "画图")
  expect((await sent).postDataJSON()).toEqual({ model: site.imageModel, prompt: "一只猫", size: "auto", quality: "auto", n: 1 })
  await waitForSavedReply(page, "完成一")
  const modified = page.waitForRequest(site.apiBase + "/v1/images/edits")
  await ask(page, "改图")
  const req = await modified
  const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData()
  expect([...form.keys()]).toEqual(["model", "prompt", "image"])
  await waitForSavedReply(page, "完成二")
})

for (const width of [390, 1280]) {
  test("英文图像设置和图片菜单无混排 " + width, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
    await setup(page, width, width === 390 ? "dark" : "light", "")
    await button(page, "Add files or change chat settings").click()
    await page.getByRole("menuitemcheckbox", { name: "Create image" }).click()
    await button(page, "Image settings").click()
    await choose(page, "Format", "GIF")
    const options = page.locator('[data-slot="popover-content"]')
    await expect(options).toContainText("Frame duration")
    await expect(options).not.toContainText(/[\u3400-\u9fff]/)
    await shot(page, "v04/en-gif-" + width)
    await button(page, "Reset to auto").click()
    await page.keyboard.press("Escape")
    const protocol = width === 390 ? "chat" : "responses"
    if (protocol === "chat") {
      await button(page, "Add files or change chat settings").click()
      await page.getByRole("menuitem", { name: "Chat settings" }).click()
      await button(page, "Back to categories").click()
      await button(page, "Models").click()
      await button(page, "Edit model " + site.defaultModel).click()
      await page.getByLabel("Chat endpoint").selectOption("chat")
      await button(page, "Save model").click()
      await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click()
    }
    const actions = [[generate], "Ready"]
    await page.route(protocol === "chat" ? completions : responses, route => route.fulfill(turn(protocol, actions.shift()!)))
    await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
    await ask(page, "Draw a cat")
    await waitForSavedReply(page, "Ready")
    await button(page, "Image actions").click()
    await expect(menu(page, "Regenerate image")).toBeVisible()
    await expect(page.getByRole("menu")).not.toContainText(/[\u3400-\u9fff]/)
    await shot(page, "v04/en-actions-" + width)
  })
}
