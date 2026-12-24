import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { home, reply, site, test, waitForSavedReply } from "./mock-api"

test.use({ features: { unified: false } })

async function ask(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill(text)
  await box.press("Enter")
}

const url = site.apiBase + "/v1/responses"
const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="

test("本机项目的指令和文档随提问发送，刷新保留归属，移出和删除保留对话", async ({ page, api }, info) => {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const nav = page.getByRole("navigation")
  await nav.getByRole("button", { name: "新建项目" }).click()
  await page.getByLabel("项目名称").fill("课程笔记")
  await page.getByLabel("项目指令").fill("请逐条整理")
  await page.getByLabel("添加项目文件").setInputFiles({
    name: "试验数据.txt", mimeType: "text/plain", buffer: Buffer.from("小麦样本有三十份"),
  })
  await expect(page.getByText(/试验数据.txt/)).toBeVisible()
  await page.getByRole("button", { name: "创建项目" }).click()
  await expect(page.getByRole("heading", { name: "课程笔记" })).toBeVisible()
  expect(api.chats).toHaveLength(0)
  await ask(page, "一共有多少份？")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0])).toMatchObject({ store: false, input: [
    { role: "system", content: "请逐条整理" }, { role: "user", content: expect.stringContaining("小麦样本有三十份") },
    { role: "user", content: "一共有多少份？" },
  ] })
  await page.reload()
  const folder = nav.getByRole("button", { name: "课程笔记", exact: true })
  await folder.click()
  await expect(page.getByRole("heading", { name: "课程笔记" })).toBeVisible()
  await nav.getByText("一共有多少份？").click()
  await expect(page.getByText(reply)).toBeVisible()
  await page.screenshot({ path: info.outputPath("project.png"), animations: "disabled" })
  await nav.getByRole("button", { name: "新对话" }).click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await ask(page, "普通问题")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[1]).input).toEqual([{ role: "user", content: "普通问题" }])
  await folder.click()
  await expect(nav.getByText("普通问题")).toHaveCount(0)
  await nav.getByText("一共有多少份？").click()
  await nav.getByRole("button", { name: "更多操作" }).click()
  await page.getByRole("menuitem", { name: "移至项目" }).click()
  await page.getByRole("button", { name: "移出项目" }).click()
  await expect(nav.getByText("普通问题")).toBeVisible()
  await ask(page, "移出后继续")
  await expect.poll(() => api.chats.length).toBe(3)
  expect(api.chats[2]).not.toContain("小麦样本")
  await nav.getByRole("button", { name: "设置项目 课程笔记" }).click()
  await page.getByRole("button", { name: "删除项目" }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
  await expect(folder).toHaveCount(0)
  await expect(nav.getByText("一共有多少份？")).toBeVisible()
})

test("联网搜索与思考强度通过 Responses 发送，真实引用可点，轻度省略强制工具要求", async ({ page, api }, info) => {
  const source = { type: "url_citation", url: "https://example.test/pub", title: "资料来源" }
  await page.route(site.apiBase + "/v1/alpha/search", route => route.fulfill({
    json: { output: "已找到资料", results: [source] },
  }))
  await page.route(url, route => route.fulfill({
    contentType: "text/event-stream", body: [
      { type: "response.reasoning_summary_text.delta", delta: "思考摘要" },
      { type: "response.output_text.delta", delta: "检索结果" },
      { type: "response.output_text.annotation.added", annotation: source },
      { type: "response.completed" },
    ].map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join(""),
  }), { times: 1 })
  await page.route(url, route => route.fulfill({
    json: { output: [{ type: "function_call", name: "web_run", call_id: "s1",
      arguments: JSON.stringify({ search_query: [{ q: "资料" }] }) }] },
  }), { times: 1 })
  await page.goto(home)
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "高", exact: true }).click()
  await page.keyboard.press("Escape")
  await page.reload()
  await expect(page.getByRole("combobox", { name: /GPT-6\.3 Astra 高/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "搜索网页", exact: true })).toHaveCount(0)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await expect(page.getByRole("button", { name: "关闭搜索网页" })).toBeVisible()
  const sending = page.waitForRequest(url)
  await ask(page, "搜索资料")
  const request = await sending
  expect(request.postDataJSON()).toMatchObject({
    store: false, stream: true, tools: [{ type: "function", name: "web_run" }],
    tool_choice: "required", reasoning: { effort: "high", summary: "auto" },
  })
  await expect(page.getByText("检索结果")).toBeVisible()
  const toggle = page.getByRole("button", { name: "已搜索 · 1 个来源" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(page.locator('[data-slot="reasoning-trigger"]')).toHaveCount(1)
  await expect(page.getByText("思考摘要")).toBeHidden()
  await toggle.click()
  await expect(page.getByText("思考摘要")).toBeVisible()
  await expect(page.getByRole("link", { name: /资料来源/ })).toHaveAttribute("href", source.url)
  await page.screenshot({ path: info.outputPath("search.png"), animations: "disabled" })
  await page.getByRole("button", { name: "新对话" }).click()
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "轻度" }).click()
  await page.keyboard.press("Escape")
  await ask(page, "普通问题")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0])).toEqual({
    store: false, model: site.defaultModel, stream: true, input: [{ role: "user", content: "普通问题" }],
    reasoning: { effort: "low", summary: "auto" }, include: ["reasoning.encrypted_content"], tools: [
      expect.objectContaining({ type: "function", name: "web_run" }),
      expect.objectContaining({ type: "function", name: "calculate" }),
      expect.objectContaining({ type: "function", name: "count_text" }),
      expect.objectContaining({ type: "function", name: "generate_image" }),
    ],
  })
})

test("生图后可从资料库复用图片，本机工具调用后继续回答", async ({ page }, info) => {
  const requests: string[] = []
  const outputs = [
    [{ type: "function_call", call_id: "draw", name: "generate_image", arguments: '{"prompt":"画一个圆点"}' }],
    [{ type: "message", content: [{ type: "output_text", text: "圆点画好了" }] }],
    [{ type: "function_call", name: "calculate", call_id: "id1",
      arguments: JSON.stringify({ operation: "multiply", a: 5, b: 8 }) }],
    [{ type: "message", content: [{ type: "output_text", text: "答案为四十" }] }],
  ]
  await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
  await page.route(url, route => {
    requests.push(route.request().postData()!)
    return route.fulfill({ json: { output: outputs.shift() } })
  })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, "画一个圆点")
  await expect(page.getByRole("button", { name: "下载图片" })).toBeVisible()
  expect(JSON.parse(requests[0])).not.toHaveProperty("tool_choice")
  expect(JSON.parse(requests[0]).tools).toContainEqual(expect.objectContaining({ type: "function", name: "generate_image" }))
  await waitForSavedReply(page, "圆点画好了")
  await page.reload()
  await page.getByRole("button", { name: "资料库" }).click()
  await page.getByRole("button", { name: "添加到对话 生成的图像" }).click()
  await expect(page.locator(".aui-composer-attachments img").first()).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "本机工具" }).click()
  await ask(page, "计算五乘八")
  await expect(page.getByText("答案为四十")).toBeVisible()
  await expect(page.getByText("计算器 · 40")).toBeVisible()
  expect(JSON.parse(requests[2]).input[0].content).toContainEqual({ type: "input_image", image_url: "data:image/png;base64," + png })
  expect(JSON.parse(requests[3]).input.at(-1)).toEqual({ type: "function_call_output", call_id: "id1", output: "40" })
  await page.screenshot({ path: info.outputPath("calculator.png"), animations: "disabled" })
})

test("手机创建项目、从已有对话切回项目和关闭联网", async ({ page, api }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await ask(page, "旧对话")
  await expect(page.getByText(reply)).toBeVisible()
  const drawer = page.getByRole("dialog", { name: "NewChat-ui", exact: true })
  await page.getByRole("button", { name: "打开对话列表" }).click()
  await drawer.getByRole("button", { name: "新建项目" }).click()
  await page.getByLabel("项目名称").fill("新项目")
  await page.getByLabel("项目指令").fill("请归纳重点")
  await page.getByRole("button", { name: "创建项目" }).click()
  await expect(page.getByRole("dialog", { name: "新建项目" })).not.toBeVisible()
  await expect(drawer).not.toBeVisible()
  await expect(page.getByRole("heading", { name: "新项目" })).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath("mobile-project.png"), animations: "disabled" })
  await page.getByRole("button", { name: "关闭搜索网页" }).click()
  await ask(page, "写提纲")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[1]).input).toEqual([
    { role: "system", content: "请归纳重点" }, { role: "user", content: "写提纲" },
  ])
})

test("退出临时聊天恢复原对话和草稿，临时消息和附件未写入备份", async ({ page, api }) => {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await ask(page, "应保留的日常消息")
  await expect(page.getByText(reply)).toBeVisible()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("我的草稿")
  await page.getByRole("button", { name: "临时聊天", exact: true }).click()
  await expect(page.getByRole("heading", { name: "临时聊天" })).toBeVisible()
  await expect(page.getByRole("combobox")).toBeVisible()
  const picker = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "上传图片和文件" }).click()
  await (await picker).setFiles({ name: "私有文件.txt", mimeType: "text/plain", buffer: Buffer.from("不进入历史的资料") })
  // 附件处理完之前不能发送，等发送键可用再按回车。
  await box.fill("这是临时问题")
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeEnabled()
  await box.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats[1]).toContain("不进入历史的资料")
  expect(api.chats[1]).not.toContain("日常消息")
  await page.getByRole("button", { name: "退出临时聊天" }).click()
  await expect(page.getByText(reply)).toBeVisible()
  await expect(box).toHaveValue("我的草稿")
  await expect(page.getByText("这是临时问题")).toHaveCount(0)
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  await selectCategory(page, "数据")
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "导出全部对话" }).click()
  const backup = await text(await (await download).createReadStream())
  expect(backup).toContain("应保留的日常消息")
  expect(backup).not.toMatch(/临时问题|私有文件|不进入历史的资料/)
})

test("模型能力设置按账号恢复，兼容接口保留本机工具并可单独关闭搜索或思考", async ({ page }, info) => {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  await selectCategory(page, "模型")
  await page.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  const dialog = page.getByRole("region", { name: "编辑模型" })
  await expect(page.getByRole("dialog")).toHaveCount(1)
  await expect(dialog.getByLabel("对话接口")).toHaveValue("responses")
  await page.screenshot({ path: info.outputPath("capabilities.png"), animations: "disabled" })
  await dialog.getByRole("switch", { name: "推理与思考强度" }).click()
  await dialog.getByLabel("对话接口").selectOption("chat")
  await expect(dialog.getByRole("switch", { name: "联网搜索" })).toBeEnabled()
  await expect(dialog.getByRole("switch", { name: "本机工具调用" })).toBeEnabled()
  const images = dialog.getByRole("switch", { name: "图像生成" })
  await expect(images).toBeEnabled()
  await expect(images).toBeChecked()
  await images.click()
  await expect(images).not.toBeChecked()
  await dialog.getByRole("switch", { name: "联网搜索" }).click()
  await dialog.getByRole("button", { name: "保存模型" }).click()
  await expect(page.getByRole("region", { name: "模型列表" })).toBeVisible()
  await page.getByRole("dialog", { name: "设置", exact: true }).getByRole("button", { name: "关闭" }).click()
  await expect(page.getByRole("button", { name: "关闭搜索网页" })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(page.getByRole("button", { name: /思考强度/ })).toHaveCount(0)
  const path = site.apiBase + "/v1/chat/completions"
  await page.route(path, route => route.fulfill({
    contentType: "text/event-stream",
    body: 'data: {"choices":[{"delta":{"content":"兼容回复"}}]}\n\ndata: [DONE]\n\n',
  }))
  const sent = page.waitForRequest(path)
  await ask(page, "兼容问题")
  await expect(page.getByText("兼容回复")).toBeVisible()
  expect((await sent).postDataJSON()).toEqual({
    model: site.defaultModel, store: false, stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "兼容问题" }],
    tools: [
      { type: "function", function: expect.objectContaining({ name: "calculate" }) },
      { type: "function", function: expect.objectContaining({ name: "count_text" }) },
    ],
  })
})
