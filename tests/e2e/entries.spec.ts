import { expect, type Page } from "@playwright/test"
import { button } from "./artifact-fixtures"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { reply, site, storage, test, waitForSavedReply } from "./mock-api"
import { ask, call, latch, responses, setup, shot, turn } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP8z4APMOGVHbHSAEEsARN2AUwzAAAAAElFTkSuQmCC"
const draw = call("generate_image", "one", { prompt: "一片叶子" })

async function settings(page: Page, category: "通用" | "模型" | "个性化") {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, category)
}
async function openImages(page: Page) {
  if (page.viewportSize()!.width < 768) await button(page, "打开对话列表").click()
  await page.getByRole("button", { name: "图像", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "图像", exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

for (const width of [1280, 390]) {
  test("侧栏图像只看图片，不改模式、草稿、必用工具，也不发请求 " + width, async ({ page, api }) => {
    await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
    let calls = 0
    await page.route(responses, route => route.fulfill(turn(++calls === 1 ? [draw] : "叶子画好了")))
    await setup(page, width, "light", "")
    await ask(page, "画一片叶子")
    await waitForSavedReply(page, "叶子画好了")
    await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
    const input = page.locator("[data-chat-input]")
    await input.fill("保留这份草稿")
    // 列表是按需加载的网页文件，不算接口请求。
    const sent = () => [calls, api.chats.length, api.requests.filter(path => !path.startsWith("/assets/")).length]
    const before = sent()
    const dialog = await openImages(page)
    await expect(dialog.getByRole("img", { name: "生成的图像" })).toHaveCount(1)
    await expect(dialog.getByRole("button", { name: "生成", exact: true })).toHaveAttribute("aria-pressed", "true")
    await checkWidth(page)
    await shot(page, "v05/images-" + width)
    await dialog.getByRole("button", { name: "上传", exact: true }).click()
    await expect(dialog.getByText("没有匹配的资料").or(dialog.getByText("暂无图片"))).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    if (width === 390) await page.keyboard.press("Escape")
    await expect(input).toHaveValue("保留这份草稿")
    await expect(button(page, "返回聊天")).toHaveText("编程")
    await expect(button(page, "关闭搜索网页")).toBeVisible()
    expect(sent()).toEqual(before)
    // 要创建时再切换，规则与菜单和 /image 相同。
    await (await openImages(page)).getByRole("button", { name: "创建图像", exact: true }).click()
    await expect(button(page, "关闭创建图像")).toBeVisible()
    await expect(button(page, "返回聊天")).toHaveCount(0)
    await expect(input).toHaveValue("保留这份草稿")
    expect(calls).toBe(before[0])
  })
}

test("当前模型不能生图时仍可查看旧图片，创建按钮说明原因", async ({ page }) => {
  await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  let calls = 0
  await page.route(responses, route => route.fulfill(turn(++calls === 1 ? [draw] : "叶子画好了")))
  await setup(page, 1280, "light", "")
  await ask(page, "画一片叶子")
  await waitForSavedReply(page, "叶子画好了")
  const dialog = await settings(page, "模型")
  await button(dialog, "编辑模型 " + site.defaultModel).click()
  await dialog.getByRole("switch", { name: "图像生成" }).last().click()
  await button(dialog, "保存模型").click()
  await button(dialog, "关闭").click()
  const images = await openImages(page)
  await expect(images.getByRole("img", { name: "生成的图像" })).toHaveCount(1)
  await expect(images.getByRole("button", { name: "创建图像", exact: true })).toBeDisabled()
  await expect(images.getByText("当前模型未启用图像生成")).toBeVisible()
})

test("深度研究已包含联网，不重复显示搜索，退出后恢复原来的选择", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await expect(button(page, "关闭搜索网页")).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: /深度研究/ }).click()
  await expect(button(page, "取消深度研究")).toBeVisible()
  await expect(button(page, "关闭搜索网页")).toHaveCount(0)
  const search = (await openComposerMenu(page)).getByRole("menuitem", { name: /搜索网页/ })
  await expect(search).toContainText("深度研究已包含")
  await expect(search).toHaveAttribute("aria-disabled", "true")
  await shot(page, "v05/research-menu")
  await page.keyboard.press("Escape")
  await button(page, "取消深度研究").click()
  await expect(button(page, "关闭搜索网页")).toBeVisible()
})

test("个性化里有助手和唯一的记忆开关，切换分类保留未保存的文字", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await button(page, "账户菜单").click()
  await page.getByRole("menuitem", { name: "个性化" }).click()
  const dialog = page.getByRole("dialog", { name: "设置", exact: true })
  await expect(dialog.getByRole("heading", { name: "个性化", exact: true })).toBeVisible()
  await expect(dialog.getByRole("navigation").getByRole("button", { name: "助手", exact: true })).toHaveCount(0)
  await dialog.getByLabel("系统提示词").fill("还没保存")
  await expect(button(dialog, "记忆，停用")).toHaveCount(1)
  await shot(page, "v05/personalization")
  await selectCategory(page, "通用")
  await expect(button(dialog, "记忆，停用")).toHaveCount(0)
  await selectCategory(page, "个性化")
  await expect(dialog.getByLabel("系统提示词")).toHaveValue("还没保存")
})

test("记忆选仅手动管理时使用已保存的内容，不另外请求模型", async ({ page }) => {
  const bodies: string[] = []
  await page.route(responses, route => {
    bodies.push(route.request().postData()!)
    return route.fulfill(turn("收到" + bodies.length))
  })
  await setup(page, 1280, "light", "")
  const dialog = await settings(page, "个性化")
  await button(dialog, "记忆，停用").click()
  await page.getByRole("menuitemradio", { name: "仅手动管理" }).click()
  await expect(dialog).toContainText("不会自动提取")
  await dialog.getByLabel("添加记忆").fill("回答用表格")
  await button(dialog, "添加").click()
  await expect(dialog.getByText("回答用表格")).toBeVisible()
  await expect(dialog.getByLabel("添加记忆")).toHaveValue("")
  await button(dialog, "关闭").click()
  await ask(page, "列出三种作物")
  await waitForSavedReply(page, "收到1")
  await page.waitForTimeout(500)
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toContain("回答用表格")
  expect(await storage(page, "memories")).toMatchObject([{ text: "回答用表格", source: "manual" }])
})

test("模型关闭工具调用后，菜单说明编程不能用的原因，斜杠命令同样不提供", async ({ page }) => {
  await setup(page, 1280, "light", "")
  const dialog = await settings(page, "模型")
  await button(dialog, "编辑模型 " + site.defaultModel).click()
  await dialog.getByRole("switch", { name: /^工具调用/ }).click()
  await button(dialog, "保存模型").click()
  await button(dialog, "关闭").click()
  const code = (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: /编程/ })
  await expect(code).toContainText("当前模型已关闭工具调用。")
  await expect(code).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  await page.locator("[data-chat-input]").fill("/")
  await expect(page.getByRole("option", { name: /搜索网页/ })).toBeVisible()
  await expect(page.getByRole("option", { name: /编程|深度研究/ })).toHaveCount(0)
})

test("追问建议没有开启时可以只要一次，点击前说明计费，重复点击只请求一次", async ({ page }) => {
  const gate = latch()
  const bodies: { stream: boolean }[] = []
  await page.route(responses, async route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    if (body.stream) return route.fulfill(turn("答复" + bodies.length))
    await gate.ready
    return route.fulfill(turn("怎么施肥？\n何时浇水？\n如何防虫？"))
  })
  await setup(page, 1280, "light", "")
  await ask(page, "玉米怎么种")
  await waitForSavedReply(page, "答复1")
  expect(bodies).toHaveLength(1)
  await button(page, "更多").click()
  const item = page.getByRole("menuitem", { name: /推荐追问/ })
  await expect(item).toContainText("会调用一次模型，可能计费")
  await item.click()
  await expect(page.getByText("正在生成追问建议…")).toBeVisible()
  await button(page, "更多").click()
  await page.getByRole("menuitem", { name: /推荐追问/ }).click()
  gate.release()
  const suggestions = page.locator(".aui-thread-followup-suggestion")
  await expect(suggestions).toHaveText(["怎么施肥？", "何时浇水？", "如何防虫？"])
  await shot(page, "v05/follow-ups")
  expect(bodies.map(body => !!body.stream)).toEqual([true, false])
  await suggestions.first().click()
  await expect(page.locator("[data-chat-input]")).toHaveValue("怎么施肥？")
  // 重新生成后是另一条回答，不显示旧建议。
  await page.locator("[data-chat-input]").fill("")
  await button(page, "重新生成").click()
  await waitForSavedReply(page, "答复3")
  await expect(suggestions).toHaveCount(0)
})

test("任务进行中显示最后收到内容的时间，不请求模型", async ({ page }) => {
  await page.clock.install()
  const gate = latch()
  let calls = 0
  await page.route(responses, async route => {
    if (++calls === 1) return route.fulfill(turn([call("calculate", "sum", { operation: "add", a: 1, b: 2 })]))
    await gate.ready
    return route.fulfill(turn(reply))
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "核对费用")
  await expect.poll(() => calls).toBe(2)
  await page.locator("[data-slot=run-activity]").getByRole("button", { name: "思考中" }).click()
  await expect(button(page, "暂停任务")).toBeVisible()
  await expect(page.getByText(/前收到内容/)).toHaveCount(0)
  await page.clock.runFor(21_000)
  await expect(page.getByText("20 秒前收到内容")).toBeVisible()
  await shot(page, "v05/last-received")
  expect(calls).toBe(2)
  gate.release()
  await page.clock.resume()
  await waitForSavedReply(page, reply)
  await expect(page.getByText(/前收到内容/)).toHaveCount(0)
})
