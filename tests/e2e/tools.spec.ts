import { expect, type Page } from "@playwright/test"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { home, loginLink, reply, site, test, waitForSavedReply } from "./mock-api"

const responses = site.apiBase + "/v1/responses"
const completions = site.apiBase + "/v1/chat/completions"
const search = site.apiBase + "/v1/alpha/search"
const commands = { search_query: [{ q: "杨凌气象预报", recency: 3, domains: ["weather.example.test"] }] }
const webCall = {
  type: "function_call", name: "web_run", call_id: "q-1", arguments: JSON.stringify(commands),
}
const web = { type: "function", name: "web_run" }
const automatic = [web, { type: "function", name: "calculate" }, { type: "function", name: "count_text" },
  { type: "function", name: "generate_image" }]
const source = { type: "text_result", ref_id: "turn0search0", title: "气象台预报", url: "https://weather.example.test/forecast" }

async function ask(page: Page, question: string) {
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill(question)
  await box.press("Enter")
}

function answer(text: string) {
  return { type: "message", role: "assistant", content: [{ type: "output_text", text }] }
}

function stream(...events: object[]) {
  return { contentType: "text/event-stream", body: events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n" }
}

async function screenshot(page: Page, name: string) {
  await checkWidth(page)
  await page.screenshot({ path: "test-results/S/" + name + ".png", animations: "disabled" })
}

test("自动提供搜索、生图和两个本机函数，模型直接回答时只发一次对话请求", async ({ page, api }) => {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await ask(page, "请把这句话翻译成英文")
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats).toHaveLength(1)
  const body = JSON.parse(api.chats[0])
  expect(body.tools).toMatchObject(automatic)
  expect(body).not.toHaveProperty("tool_choice")
  await expect(page.getByText(/正在搜索|已搜索|思考过程|联网搜索不可用/)).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test("模型自动联网，按函数编号续答，来源安全去重 " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" })
    const requests: string[] = []
    const summary = "气象台 8 时发布预报，今天有小雨。"
    await page.route(responses, route => {
      requests.push(route.request().postData()!)
      if (requests.length > 1) return route.fulfill({ json: { output: [answer("今天有小雨，出门记得带伞。")] } })
      return route.fulfill(stream(
        { type: "response.output_item.added", output_index: 0, item: { ...webCall, id: "fc", arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 0, delta: webCall.arguments.slice(0, 9) },
        { type: "response.function_call_arguments.delta", item_id: "fc", delta: webCall.arguments.slice(9) },
        { type: "response.completed" },
      ))
    })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route(search, async route => {
      await gate
      await route.fulfill({ json: {
        output: summary, encrypted_output: "不要回传这段密文",
        results: [source, source, { url: "javascript:alert(1)" }, { url: "data:text/html,测试" },
          { url: "https://user:pwd@example.test" }, { url: "http://station.example.test/notice", title: "观测站公告" }],
      } })
    })
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    const pending = page.waitForRequest(search)
    await ask(page, "今天杨凌出门要带伞吗？")
    try {
      const request = await pending
      expect(request.method()).toBe("POST")
      expect(request.headers().authorization).toBe("Bearer sk-browser-test")
      expect(request.postDataJSON()).toEqual({
        id: expect.any(String), model: site.defaultModel, commands, settings: { external_web_access: true },
        input: [{ role: "user", type: "message", content: [{ type: "input_text", text: "今天杨凌出门要带伞吗？" }] }],
      })
      expect(request.postData()).not.toContain("sk-browser-test")
      const progress = page.getByRole("button", { name: "正在搜索" })
      await expect(progress).toHaveAttribute("aria-expanded", "false")
      await progress.click()
      await expect(page.getByText("正在搜索：杨凌气象预报")).toBeVisible()
      await progress.click()
      await screenshot(page, "searching-" + width)
    } finally { release() }
    await expect(page.getByText("今天有小雨，出门记得带伞。")).toBeVisible()
    await expect(page.getByText(/正在搜索/)).toHaveCount(0)
    expect(requests).toHaveLength(2)
    expect(JSON.parse(requests[0]).tools).toMatchObject(automatic)
    expect(JSON.parse(requests[1])).not.toHaveProperty("tool_choice")
    expect(JSON.parse(requests[1]).input.slice(-2)).toEqual([webCall, { type: "function_call_output", call_id: "q-1", output: summary }])
    expect(requests[1]).not.toContain("不要回传这段密文")
    const links = page.locator('[data-role="assistant"]').getByRole("link")
    const sources = page.getByRole("button", { name: "已搜索 · 2 个来源" })
    await expect(sources).toHaveAttribute("aria-expanded", "false")
    await expect(links).toHaveCount(0)
    await sources.click()
    await expect(links).toHaveCount(2)
    await expect(links.first()).toHaveAttribute("href", source.url)
    await expect(links.first()).toHaveAttribute("target", "_blank")
    await expect(links.first()).toHaveAttribute("rel", /noopener/)
    await expect(links.last()).toHaveAttribute("href", "http://station.example.test/notice")
    await screenshot(page, "search-" + width)
    const menu = await openComposerMenu(page)
    const mode = menu.getByRole("menuitemcheckbox")
    await expect(mode).toHaveCount(3)
    await expect(mode.first()).toHaveAccessibleName("编程")
    await expect(mode.first()).not.toBeChecked()
    await expect(mode.nth(1)).toHaveAccessibleName("深度研究 分工检索")
    await expect(mode.nth(1)).not.toBeChecked()
    await expect(mode.last()).toHaveAccessibleName("创建图像")
    await expect(mode.last()).not.toBeChecked()
    await expect(menu.getByRole("switch")).toHaveCount(0)
    const once = menu.getByRole("group", { name: "本次必用 · 可多选" })
    await expect(once).toBeVisible()
    await expect(once.getByRole("menuitemcheckbox")).toHaveCount(0)
    await expect(once.getByRole("menuitem")).toHaveCount(2)
    await screenshot(page, "menu-" + width)
  })

  test("长来源折叠在正文前，保留正文链接、复制和刷新后的全部来源 " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 700 : 800 })
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" })
    await page.addInitScript(() => {
      let copied = ""
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => { copied = value }, readText: async () => copied,
      } })
    })
    const annotations = Array.from({ length: 40 }, (_, index) => ({
      type: "url_citation", title: "气象台每日预报资料 " + (index + 1), url: source.url + "/" + index,
    }))
    const marker = "\ue200cite\ue202turn1search1\ue202turn1reddit17\ue201"
    const link = "[查看原文](https://example.test/news)"
    const content = "查询结果。" + marker + link
    await page.route(responses, route => route.fulfill(stream(
      { type: "response.output_text.delta", delta: "查询结果。" + marker.slice(0, 7) },
      { type: "response.output_text.delta", delta: marker.slice(7) + link },
      { type: "response.output_text.annotation.added", annotation: annotations[0] },
      { type: "response.completed", response: { output: [{ type: "message", content: [{ text: content, annotations }] }] } },
    )))
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    await ask(page, "核对气象预报")
    const row = page.locator('[data-role="assistant"]')
    const toggle = row.getByRole("button", { name: "已搜索 · 40 个来源" })
    const answer = row.getByRole("link", { name: "查看原文" })
    const group = row.getByRole("group", { name: "来源" })
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expect(answer).toHaveAttribute("href", "https://example.test/news")
    await expect(row).not.toContainText(/turn1|[\ue200-\ue202]/)
    await expect(group).toHaveCount(0)
    expect((await toggle.boundingBox())!.y).toBeLessThan((await answer.boundingBox())!.y)
    await row.getByRole("button", { name: "复制", exact: true }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("查询结果。" + link)
    await toggle.click()
    await expect(group.getByRole("link")).toHaveCount(40)
    const panel = row.locator('[data-slot="reasoning-text"]')
    expect(await panel.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= innerHeight * 0.4)).toBe(true)
    await group.getByRole("link").last().scrollIntoViewIfNeeded()
    await expect(group.getByRole("link").last()).toBeInViewport()
    await checkWidth(page)
    await waitForSavedReply(page, content)
    await page.reload()
    if (width === 390) await page.getByRole("button", { name: "打开对话列表" }).click()
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "核对气象预报", exact: true }).click()
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expect(answer).toBeVisible()
    await expect(row).not.toContainText(/turn1|[\ue200-\ue202]/)
    await toggle.click()
    await expect(group.getByRole("link")).toHaveCount(40)
  })
}

test("指定联网和本机工具可多选，分别满足一次后本问续答和下一问均恢复自动", async ({ page }) => {
  const requests: string[] = []
  const calc = { type: "function_call", call_id: "calc", name: "calculate", arguments: '{"operation":"multiply","a":5,"b":3}' }
  const outputs = [[webCall], [calc], [answer("共十五毫米")], [answer("下一问直接回答")]]
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    return route.fulfill({ json: { output: outputs.shift() } })
  })
  await page.route(search, route => route.fulfill({ json: { output: "日降水量 5 毫米" } }))
  await page.goto(home)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "本机工具" }).click()
  await expect(page.getByRole("button", { name: "关闭搜索网页" })).toBeVisible()
  await expect(page.getByRole("button", { name: "关闭本机工具" })).toBeVisible()
  await ask(page, "查今天的降水量并乘以三")
  await expect(page.getByText("共十五毫米")).toBeVisible()
  await expect(page.getByText("计算器 · 15")).toBeVisible()
  await expect(page.getByRole("button", { name: /关闭搜索网页|关闭本机工具/ })).toHaveCount(0)
  await ask(page, "下一问")
  await expect(page.getByText("下一问直接回答")).toBeVisible()
  const bodies = requests.map(item => JSON.parse(item))
  expect(bodies).toHaveLength(4)
  expect(bodies[0]).toMatchObject({ tool_choice: "required", tools: [web] })
  expect(bodies[1]).toMatchObject({ tool_choice: "required", tools: automatic.slice(1, 3) })
  for (const auto of bodies.slice(2)) {
    expect(auto).not.toHaveProperty("tool_choice")
    expect(auto.tools).toMatchObject(automatic)
  }
})

async function toolSettings(page: Page) {
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "打开对话列表" }).click()
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const dialog = await selectCategory(page, "模型")
  const group = dialog.getByRole("group", { name: "工具", exact: true })
  await expect(group).toBeVisible()
  return {
    option: (name: string) => group.getByRole("switch", { name, exact: true }),
    close: async () => {
      await dialog.getByRole("button", { name: "关闭", exact: true }).click()
      await expect(dialog).toHaveCount(0)
      if (page.viewportSize()!.width < 768) {
        const drawer = page.getByRole("dialog", { name: site.name, exact: true })
        await drawer.getByRole("button", { name: "关闭", exact: true }).click()
        await expect(drawer).toHaveCount(0)
      }
    },
  }
}

for (const width of [1280, 390]) {
  test("设置中四项工具默认开启，可以单独停用、刷新保留和全部关闭 " + width, async ({ page, api }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" })
    await page.goto(home)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
    const { option, close } = await toolSettings(page)
    for (const label of ["联网搜索", "计算器", "字数统计", "图像生成"]) await expect(option(label)).toBeChecked()
    await screenshot(page, "settings-" + width)
    await option("联网搜索").click()
    await expect(option("联网搜索")).not.toBeChecked()
    await close()
    await expect(page.getByRole("button", { name: "关闭搜索网页" })).toHaveCount(0)
    const menu = await openComposerMenu(page)
    await expect(menu.getByRole("menuitem", { name: "搜索网页" })).toHaveCount(0)
    await expect(menu.getByRole("menuitemcheckbox", { name: "创建图像" })).toBeVisible()
    await expect(menu.getByRole("menuitem", { name: "本机工具" })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.reload()
    await openComposerMenu(page)
    await expect(menu.getByRole("menuitemcheckbox", { name: "创建图像" })).toBeVisible()
    await expect(menu.getByRole("menuitem", { name: "搜索网页" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await ask(page, "禁用搜索")
    await expect(page.getByText(reply)).toHaveCount(1)
    expect(JSON.parse(api.chats[0]).tools).toMatchObject(automatic.slice(1))
    expect(JSON.parse(api.chats[0])).not.toHaveProperty("tool_choice")
    await toolSettings(page)
    await expect(option("联网搜索")).not.toBeChecked()
    await option("计算器").click()
    await option("图像生成").click()
    await close()
    await ask(page, "只留字数统计")
    await expect(page.getByText(reply)).toHaveCount(2)
    expect(JSON.parse(api.chats[1]).tools).toMatchObject([automatic[2]])
    await toolSettings(page)
    await option("字数统计").click()
    await close()
    await openComposerMenu(page)
    await expect(menu.getByText(/本次必用|本机工具|创建图像|搜索网页/)).toHaveCount(0)
    await page.keyboard.press("Escape")
    await ask(page, "全部关闭")
    await expect(page.getByText(reply)).toHaveCount(3)
    expect(JSON.parse(api.chats[2])).not.toHaveProperty("tools")
    expect(JSON.parse(api.chats[2])).not.toHaveProperty("tool_choice")
  })
}

test("工具开关按账号隔离，原账号可重新启用自动搜索", async ({ page, api }) => {
  await page.goto(home)
  const { option, close } = await toolSettings(page)
  await option("联网搜索").click()
  await close()
  await page.goto(loginLink("sk-browser-other"))
  await page.reload()
  await expect((await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" })).toBeVisible()
  await page.keyboard.press("Escape")
  await ask(page, "另一个账户")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0]).tools).toMatchObject(automatic)
  await page.goto(home)
  await page.reload()
  await toolSettings(page)
  await expect(option("联网搜索")).not.toBeChecked()
  await option("联网搜索").click()
  await expect(option("联网搜索")).toBeChecked()
  await close()
  await ask(page, "恢复自动搜索")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[1]).tools).toMatchObject(automatic)
})

for (const status of [403, 503]) {
  test("搜索失败 " + status + " 显示状态码和原因并正常续答", async ({ page }) => {
    const requests: string[] = []
    await page.route(responses, route => {
      requests.push(route.request().postData()!)
      return route.fulfill({ json: { output: requests.length === 1 ? [webCall] : [answer("暂时无法核实最新信息，建议查看气象台公告。")] } })
    })
    await page.route(search, route => route.fulfill({
      status, json: { error: { message: "上游繁忙 sk-leak-123" } },
    }))
    await page.goto(home)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
    await ask(page, "查一下天气")
    await expect(page.getByText(new RegExp("^联网搜索不可用：HTTP " + status + " "))).toBeVisible()
    await expect(page.getByText("暂时无法核实最新信息，建议查看气象台公告。")).toBeVisible()
    await expect(page.getByText(/正在搜索|已搜索|sk-leak/)).toHaveCount(0)
    await expect(page.getByRole("alert")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "账户菜单" })).toBeVisible()
    expect(requests).toHaveLength(2)
    const body = JSON.parse(requests[1])
    expect(body.input.at(-1)).toMatchObject({
      type: "function_call_output", call_id: "q-1", output: expect.stringContaining("HTTP " + status),
    })
    expect(body.tools).toMatchObject(automatic.slice(1))
    expect(body).not.toHaveProperty("tool_choice")
    expect(requests[1]).not.toContain("sk-leak")
    if (status === 503) await screenshot(page, "unavailable")
  })
}

test("搜索返回 401 按登录失效处理，不继续请求并恢复提问", async ({ page, api }) => {
  await page.route(responses, route => route.fulfill({ json: { output: [webCall] } }), { times: 1 })
  await page.route(search, route => route.fulfill({ status: 401, json: { error: "模拟到期" } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await ask(page, "查阅天气记录")
  await expect(page.getByRole("alert")).toContainText("登录已失效")
  await expect(page.getByRole("textbox", { name: "输入问题" })).toHaveValue("查阅天气记录")
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible()
  expect(api.chats).toHaveLength(0)
})

test("停止生成会中止正在进行的搜索，不展示过期进度或发起续答", async ({ page, api }) => {
  await page.route(responses, route => route.fulfill({ json: { output: [webCall] } }), { times: 1 })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(search, async route => {
    await gate
    await route.fulfill({ json: { output: "已停止的内容" } })
  })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const request = page.waitForRequest(search)
  await ask(page, "搜索后停止")
  await request
  try {
    await expect(page.getByText(/正在搜索/)).toBeVisible()
    await page.getByRole("button", { name: "停止生成" }).click()
    await expect(page.getByText(/正在搜索|已搜索|联网搜索不可用/)).toHaveCount(0)
  } finally { release() }
  await ask(page, "再次提问")
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).not.toContain("已停止的内容")
})

test("兼容接口强制联网，拼接流式调用，后续自动打开页面并查找原文", async ({ page }) => {
  const requests: string[] = []
  const searches: string[] = []
  const followup = { open: [{ ref_id: "turn0search0", lineno: 12 }], find: [{ ref_id: source.url, pattern: "小雨" }] }
  await page.route(completions, route => {
    requests.push(route.request().postData()!)
    const step = requests.length
    if (step === 3) return route.fulfill(stream({ choices: [{ delta: { content: "预报为小雨。" }, finish_reason: "stop" }] }))
    const args = JSON.stringify(step === 1 ? commands : followup)
    return route.fulfill(stream(
      { choices: [{ delta: { tool_calls: [{ index: 0, type: "function", id: "s" + step, function: { name: "web_run", arguments: args.slice(0, 5) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] }, finish_reason: "tool_calls" }] },
    ))
  })
  await page.route(search, route => {
    searches.push(route.request().postData()!)
    return route.fulfill({ json: { output: "结果 " + searches.length, results: [source] } })
  })
  await page.goto(home)
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const settings = await selectCategory(page, "模型")
  await settings.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  await settings.getByLabel("对话接口").selectOption("chat")
  await settings.getByRole("button", { name: "保存模型" }).click()
  await settings.getByRole("button", { name: "关闭", exact: true }).click()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await ask(page, "查一下杨凌气象预报，并核对原文")
  await expect(page.getByText("预报为小雨。")).toBeVisible()
  await page.getByRole("button", { name: "已搜索 · 1 个来源" }).click()
  await expect(page.getByRole("link", { name: /气象台预报/ })).toHaveCount(1)
  expect(requests).toHaveLength(3)
  expect(searches).toHaveLength(2)
  const bodies = requests.map(value => JSON.parse(value))
  expect(bodies[0]).toMatchObject({
    tools: [{ type: "function", function: { name: "web_run" } }],
    tool_choice: { type: "function", function: { name: "web_run" } },
  })
  expect(bodies[1].tools).toMatchObject(["web_run", "calculate", "count_text", "generate_image"].map(name => ({ type: "function", function: { name } })))
  expect(bodies[1]).not.toHaveProperty("tool_choice")
  expect(bodies[2].messages.slice(1)).toEqual([commands, followup].flatMap((args, i) => [
    { role: "assistant", content: null, tool_calls: [{ id: "s" + (i + 1), type: "function", function: { name: "web_run", arguments: JSON.stringify(args) } }] },
    { role: "tool", tool_call_id: "s" + (i + 1), content: "结果 " + (i + 1) },
  ]))
  const first = JSON.parse(searches[0])
  expect(first).toMatchObject({ model: site.defaultModel, commands, id: expect.any(String) })
  expect(JSON.parse(searches[1])).toMatchObject({ model: first.model, id: first.id, commands: followup })
})

test("连续追问沿用同一个搜索编号，新对话另用编号，搜索上下文只取最近的对话正文", async ({ page }) => {
  const searches: string[] = []
  let next = 0
  await page.route(responses, route => {
    const input = route.request().postDataJSON().input
    const continuation = input.at(-1).type === "function_call_output"
    return route.fulfill({ json: { output: continuation ? [answer("检索答复 " + ++next)] : [webCall] } })
  })
  await page.route(search, route => {
    searches.push(route.request().postData()!)
    return route.fulfill({ json: { output: "查询详情", results: [source] } })
  })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  for (const question of ["首次查询", "第二次查询", "第三次查询", "另一对话首次查询"]) {
    if (next === 3) await page.getByRole("button", { name: "新对话", exact: true }).click()
    const text = "检索答复 " + (next + 1)
    await ask(page, question)
    await expect(page.getByText(text, { exact: true })).toBeVisible()
  }
  const [first, second, third, other] = searches.map(body => JSON.parse(body))
  expect(first.id).toBeTruthy()
  expect(second.id).toBe(first.id)
  expect(third.id).toBe(first.id)
  expect(other.id).not.toBe(first.id)
  expect(third.input).toEqual([
    { type: "message", role: "user", content: [{ type: "input_text", text: "第二次查询" }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "检索答复 2" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "第三次查询" }] },
  ])
  expect(other.input).toHaveLength(1)
})

test("渠道不支持独立搜索接口时改用对话接口自带的搜索，显示来源并记住，下次不再请求独立接口", async ({ page }) => {
  const hosted = { type: "web_search_call", id: "ws_1", status: "completed" }
  const cited = { type: "message", role: "assistant", content: [{ type: "output_text", text: "杨凌今天晴，气温 3 到 12 度。", annotations: [
    { type: "url_citation", url: "https://weather.example.test/forecast", title: "气象台预报" },
  ] }] }
  const requests: string[] = []
  let searches = 0
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    const body = JSON.parse(requests.at(-1)!)
    const builtin = body.tools.some((tool: { type: string }) => tool.type === "web_search")
    return route.fulfill({ json: { output: builtin ? [hosted, cited] : [webCall] } })
  })
  await page.route(search, route => {
    searches++
    return route.fulfill({ status: 500, json: { error: {
      code: "invalid_request", type: "new_api_error",
      message: "channel does not support /v1/alpha/search (request id: 2026121917321989)",
    } } })
  })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await ask(page, "今天发生了什么大事？")
  await expect(page.getByText("杨凌今天晴，气温 3 到 12 度。")).toBeVisible()
  await page.getByRole("button", { name: "已搜索 · 1 个来源" }).click()
  await expect(page.getByRole("link", { name: /气象台预报/ })).toHaveAttribute("href", "https://weather.example.test/forecast")
  await expect(page.getByText(/联网搜索不可用|正在搜索/)).toHaveCount(0)
  expect(searches).toBe(1)
  expect(requests).toHaveLength(2)
  expect(JSON.parse(requests[1]).tools).toContainEqual({ type: "web_search" })

  // 同一账号再次提问：直接用自带搜索，不再试独立接口。
  await ask(page, "再查一次")
  await expect.poll(() => requests.length).toBe(3)
  expect(JSON.parse(requests[2]).tools).toContainEqual({ type: "web_search" })
  expect(JSON.parse(requests[2]).tools.some((tool: { name?: string }) => tool.name === "web_run")).toBe(false)
  expect(searches).toBe(1)
  await screenshot(page, "builtin-search")
})

test("自带搜索开关跟随当前模型，手动恢复只影响该模型的下一次请求", async ({ page, api }) => {
  await page.goto(home)
  const { option, close } = await toolSettings(page)
  const mode = option("使用对话接口自带的搜索")
  const change = async (name: string) => {
    await page.getByRole("button", { name: /^默认模型，/ }).click()
    await page.getByRole("menuitemradio", { name }).click()
  }
  await mode.click()
  await expect(mode).toBeChecked()
  await change("DeepSeek Chat")
  await expect(mode).not.toBeChecked()
  await close()
  await ask(page, "第二个模型")
  await expect(page.getByText(reply)).toHaveCount(1)
  expect(JSON.parse(api.chats[0])).toMatchObject({ model: "deepseek-chat", tools: automatic })
  await toolSettings(page)
  await change("GPT-6.3 Astra")
  await expect(mode).toBeChecked()
  await close()
  await ask(page, "第一个模型")
  await expect(page.getByText(reply)).toHaveCount(2)
  expect(JSON.parse(api.chats[1])).toMatchObject({ model: site.defaultModel, tools: [{ type: "web_search" }, ...automatic.slice(1)] })
  await toolSettings(page)
  await mode.click()
  await expect(mode).not.toBeChecked()
  await close()
  await ask(page, "手动恢复")
  await expect(page.getByText(reply)).toHaveCount(3)
  expect(JSON.parse(api.chats[2])).toMatchObject({ model: site.defaultModel, tools: automatic })
})

test("指定联网回退后只返回 P4 引用，来源只显示一次且无未联网误报", async ({ page }) => {
  const annotation = { type: "url_citation", url: source.url, title: source.title }
  const requests: string[] = []
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    if (requests.length === 1) return route.fulfill({ json: { output: [webCall] } })
    return route.fulfill(stream(
      { type: "response.output_text.delta", delta: "今天有小雨" },
      { type: "response.output_text.annotation.added", annotation },
      { type: "response.completed", response: { status: "completed", output: [
        { type: "message", content: [{ type: "output_text", text: "今天有小雨", annotations: [annotation] }] },
      ] } },
    ))
  })
  await page.route(search, route => route.fulfill({ status: 500, json: { error: { message: "channel does not support /v1/alpha/search" } } }))
  await page.goto(home)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await ask(page, "联网查天气")
  await page.getByRole("button", { name: "已搜索 · 1 个来源" }).click()
  await expect(page.getByRole("link", { name: /气象台预报/ })).toHaveCount(1)
  await expect(page.getByText("今天有小雨")).toBeVisible()
  await expect(page.getByText(/联网搜索不可用|无法确认已联网|正在搜索/)).toHaveCount(0)
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(requests).toHaveLength(2)
  expect(JSON.parse(requests[1])).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: { type: "web_search" } })
})

test("独立和自带搜索都失败时同时显示两个脱敏原因，继续回答", async ({ page }) => {
  const requests: string[] = []
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    if (requests.length === 1) return route.fulfill({ json: { output: [webCall] } })
    if (requests.length === 2) return route.fulfill({ status: 403, json: { error: { message: "暂不开放联网 sk-hidden" } } })
    return route.fulfill({ json: { output: [answer("暂时无法核实，建议查看当地气象预报。")] } })
  })
  await page.route(search, route => route.fulfill({ status: 500, json: { error: { message: "channel does not support /v1/alpha/search sk-private" } } }))
  await page.goto(home)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  await ask(page, "请查今日天气")
  await expect(page.getByText(/独立搜索.*HTTP 500 channel does not support/)).toBeVisible()
  await expect(page.getByText(/自带搜索.*HTTP 403.*暂不开放联网/)).toBeVisible()
  await expect(page.getByText("暂时无法核实，建议查看当地气象预报。")).toBeVisible()
  await expect(page.getByText(/正在搜索|sk-hidden|sk-private/)).toHaveCount(0)
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(requests).toHaveLength(3)
  expect(requests.join("")).not.toMatch(/sk-hidden|sk-private/)
  expect(JSON.parse(requests[2])).not.toHaveProperty("tool_choice")
  expect(JSON.stringify(JSON.parse(requests[2]).tools ?? [])).not.toMatch(/web_search|web_run/)
  await screenshot(page, "search-failed-both")
})
