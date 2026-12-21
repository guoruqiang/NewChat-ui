import { expect, type Page } from "@playwright/test"
import { button, exportAll, restoreAll } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { test, waitForSavedReply } from "./mock-api"
import { ask, calculate, completions, latch, question, responses, setup, shot, turn, useCompletions } from "./task-fixtures"

const nav = (page: Page) => page.getByRole("navigation", { name: "对话列表" })
const input = (page: Page) => page.locator("[data-chat-input]")
const settings = (page: Page) => page.getByRole("dialog", { name: "设置", exact: true })

async function open(page: Page, category: Parameters<typeof selectCategory>[1]) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, category)
}

async function close(page: Page) {
  await button(settings(page), "关闭").click()
  await expect(settings(page)).toBeHidden()
}

async function more(page: Page, title: string, action: string) {
  const row = nav(page).locator('[data-slot="aui_thread-list-item"]').filter({ hasText: title })
  await row.hover()
  await button(row, "更多操作").click()
  await page.getByRole("menuitem", { name: action, exact: true }).click()
}

async function memory(page: Page, enable: boolean) {
  const dialog = await open(page, "个性化")
  await button(dialog, enable ? "记忆，停用" : "记忆，开启").click()
  await page.getByRole("menuitemradio", { name: enable ? "开启" : "停用", exact: true }).click()
  await close(page)
}

async function storage(page: Page, suffix: string) {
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

test("会话按置顶时间倒序，归档可打开与明确恢复，命令和检索保留草稿", async ({ page, api }) => {
  await setup(page, 1280, "dark", "")
  for (const title of ["白露笔记", "小麦项目"]) {
    api.reply = title + "正文 Quasar"
    await ask(page, title)
    await waitForSavedReply(page, api.reply)
    await more(page, title, "置顶")
    await button(nav(page), "新对话").click()
  }
  const titles = nav(page).locator('[data-slot="aui_thread-list-item-title"]')
  await expect(titles).toHaveText(["小麦项目", "白露笔记"])
  await expect(nav(page).getByText("已置顶")).toBeVisible()
  await more(page, "小麦项目", "归档")
  await button(nav(page), "已归档 (1)").click()
  await nav(page).getByText("小麦项目").click()
  await expect(page.getByText(api.reply)).toBeVisible()
  await shot(page, "BB/groups")
  await expect(button(nav(page), "已归档 (1)")).toBeVisible()
  const filter = page.getByRole("searchbox", { name: "搜索对话" })
  await filter.fill("小麦")
  await button(nav(page), "已归档 (1)").click()
  await expect(titles).toHaveCount(0)
  await button(nav(page), "已归档 (1)").click()
  await expect(titles).toHaveText(["小麦项目"])
  await page.reload()
  await button(nav(page), "已归档 (1)").click()
  await more(page, "小麦项目", "取消归档")
  await expect(titles).toHaveText(["小麦项目", "白露笔记"])
  await more(page, "白露笔记", "取消置顶")
  await input(page).fill("未发送草稿")
  await page.keyboard.press("Control+k")
  const search = page.getByRole("combobox", { name: "搜索对话内容" })
  await search.fill("笔记正文 QUASAR")
  await expect(page.getByRole("option").locator("mark")).toHaveText("笔记正文 Quasar")
  await shot(page, "BB/search")
  await search.press("Enter")
  await expect(page.getByText("白露笔记正文 Quasar")).toBeVisible()
  await button(nav(page), "新对话").click()
  await expect(input(page)).toHaveValue("未发送草稿")
  await page.keyboard.press("Control+Shift+p")
  const command = page.getByRole("combobox", { name: "命令面板" })
  await command.fill(">切换")
  await shot(page, "BB/commands")
  await command.press("ArrowDown")
  await command.press("ArrowUp")
  await command.press("Enter")
  await expect(page.locator("html")).not.toHaveClass(/dark/)
  await page.keyboard.press("Meta+k")
  await search.fill(">设置 · 用量")
  await command.press("Enter")
  await expect(settings(page).getByRole("heading", { name: "用量" })).toBeVisible()
  await close(page)
  await expect(input(page)).toHaveValue("未发送草稿")
})

for (const protocol of ["responses", "chat"] as const) {
  test(protocol + " 用量和记忆涵盖多轮与非流式，编辑、删除、关闭均按下一次发送生效", async ({ page }) => {
    const bodies: string[] = []
    let extract = 0
    let sent = 0
    await page.route(protocol === "chat" ? completions : responses, route => {
      const body = route.request().postDataJSON()
      bodies.push(route.request().postData()!)
      const result = body.stream ? ++sent === 1 ? [calculate] : "回答" + sent :
        ++extract === 1 ? '["偏好蓝色 sk-secret"]' : "[]"
      const usage = protocol === "chat" ? { prompt_tokens: 9, completion_tokens: 5 }
        : { input_tokens: 9, output_tokens: 5, output_tokens_details: { reasoning_tokens: 2 } }
      return route.fulfill({ json: { ...turn(protocol, result).json, usage } })
    })
    await setup(page, 1280, "light", "")
    if (protocol === "chat") await useCompletions(page)
    await memory(page, true)
    await ask(page, "请计算")
    await button(page, "已更新记忆").click()
    await expect(settings(page)).toContainText("偏好蓝色 [已隐藏]")
    expect(bodies).toHaveLength(3)
    expect(JSON.parse(bodies[2])).toMatchObject({ stream: false, store: false })
    expect(bodies[2]).toContain("请计算")
    expect(bodies[2]).toContain("回答2")
    expect(bodies[2]).not.toContain("calculate")
    await shot(page, "BB/memories-" + protocol)
    await selectCategory(page, "用量")
    await expect(settings(page)).toContainText("请求数 3 · 合计 42 token")
    for (const name of ["按日", "按模型", "按会话"]) {
      await expect(settings(page).getByRole("table", { name }).getByRole("cell")).toHaveText(["3", "27", "15", protocol === "chat" ? "0" : "6", "42"])
    }
    await expect(settings(page).getByRole("table", { name: "按会话" })).toContainText("请计算")
    await shot(page, "BB/usage-" + protocol)
    await button(settings(page), "近 30 天").click()
    await expect(settings(page)).toContainText("请求数 3 · 合计 42 token")
    await selectCategory(page, "个性化")
    await button(settings(page), "编辑").click()
    await settings(page).getByLabel("编辑记忆").fill("喜欢绿色")
    await button(settings(page), "保存").click()
    await expect(settings(page)).toContainText("喜欢绿色")
    await close(page)
    await ask(page, "继续")
    await expect.poll(() => bodies.length).toBe(5)
    expect(bodies[3]).toContain("关于用户：")
    expect(bodies[3]).toContain("喜欢绿色")
    expect(bodies[3]).not.toContain("偏好蓝色")
    await memory(page, false)
    await ask(page, "关闭后")
    await waitForSavedReply(page, "回答4")
    expect(bodies).toHaveLength(6)
    expect(bodies[5]).not.toContain("喜欢绿色")
    await memory(page, true)
    await open(page, "个性化")
    await button(settings(page), "删除").click()
    await expect(settings(page)).toContainText("暂无记忆")
    await close(page)
    await ask(page, "删除后")
    await expect.poll(() => bodies.length).toBe(8)
    expect(bodies[6]).not.toContain("喜欢绿色")
    await open(page, "用量")
    await button(settings(page), "清空用量记录").click()
    await expect(settings(page)).toContainText("请求数 0 · 合计 0 token")
    expect(await storage(page, "usage")).toBeUndefined()
  })
}

test("项目置顶保留编辑及排序，归档、锁定、记忆随备份往返，PIN 与用量不导出", async ({ page }) => {
  await page.route(responses, route => route.fulfill(turn("responses",
    route.request().postDataJSON().stream ? "后续回答" : '["需要指令说明"]')))
  await setup(page, 1280, "light", "")
  await memory(page, true)
  for (const name of ["甲项目", "乙项目"]) {
    await button(nav(page), "新建项目").click()
    await page.getByLabel("项目名称").fill(name)
    await page.getByLabel("项目指令").fill("指定项目偏好")
    await button(page, "创建项目").click()
    await expect(page.getByRole("heading", { name })).toBeVisible()
  }
  await button(nav(page), "设置项目 甲项目").click()
  await button(page, "置顶项目").click()
  await button(page, "保存项目").click()
  await button(nav(page), "设置项目 甲项目").click()
  await page.getByLabel("项目名称").fill("甲项目修改")
  await button(page, "保存项目").click()
  await expect(nav(page).locator("button[title$=项目], button[title=甲项目修改]").filter({ hasText: /甲项目|乙项目/ }))
    .toHaveText(["甲项目修改", "乙项目"])
  await button(nav(page), "甲项目修改").click()
  await ask(page, "归档与备份")
  await button(page, "已更新记忆").click()
  await selectCategory(page, "数据")
  await page.getByLabel("PIN", { exact: true }).fill("405166")
  await button(settings(page), "设置 PIN").click()
  await expect(button(settings(page), "清除 PIN 并解锁全部对话")).toBeVisible()
  await close(page)
  await more(page, "归档与备份", "置顶")
  await more(page, "归档与备份", "归档")
  await button(nav(page), "已归档 (1)").click()
  await more(page, "归档与备份", "锁定对话")
  await expect(button(nav(page), "已锁定的对话")).toBeVisible()
  const backup = await exportAll(page)
  expect(backup.conversations[0]).toMatchObject({ status: "archived", custom: { pinned: expect.any(Number), locked: true } })
  expect(backup.projects.find((p: { name: string }) => p.name === "甲项目修改").pinned).toBeGreaterThan(0)
  expect(backup.memories).toMatchObject([{ text: "需要指令说明", source: "0" }])
  expect(JSON.stringify(backup)).not.toMatch(/405166|sk-browser-test|hash|salt|usage|remoteId/)
  await button(settings(page), "清除 PIN 并解锁全部对话").click()
  await button(settings(page), "确认清除 PIN").click()
  await restoreAll(page, backup)
  const rows = await storage(page, "threads")
  expect(rows[0]).toMatchObject({ status: "archived", custom: { locked: true, pinned: backup.conversations[0].custom.pinned } })
  expect(rows[1].custom.locked).toBeUndefined()
  expect((await storage(page, "memories")).at(-1).source).toBe(rows[0].remoteId)
  expect((await storage(page, "projects")).some((p: { review: boolean; pinned: number }) => p.review && p.pinned)).toBe(true)
  await close(page)
  await button(nav(page), "已锁定的对话").click()
  await expect(button(settings(page), "设置 PIN")).toBeVisible()
  await close(page)
  await expect(page.getByText("后续回答")).toHaveCount(0)
})

test("锁定立即隐藏、刷新保留、隔离搜索和项目资料及记忆，五次错误冷却、隐藏及手动重锁", async ({ page }) => {
  const requests: string[] = []
  await page.route(responses, route => {
    const body = route.request().postDataJSON()
    requests.push(route.request().postData()!)
    return route.fulfill(turn("responses", body.stream ? "文中独特词组" : '["喜欢蓝紫色"]'))
  })
  await setup(page, 1280, "dark", "")
  await memory(page, true)
  await button(nav(page), "新建项目").click()
  await page.getByLabel("项目名称").fill("内部")
  await page.getByLabel("项目指令").fill("只用项目风格")
  await page.getByLabel("添加项目文件").setInputFiles({
    name: "观测资料.txt", mimeType: "text/plain", buffer: Buffer.from("独有项目材料"),
  })
  await expect(page.getByText(/观测资料.txt/)).toBeVisible()
  await button(page, "创建项目").click()
  await expect(page.getByRole("heading", { name: "内部" })).toBeVisible()
  await ask(page, "隐私内容")
  await expect(button(page, "已更新记忆")).toBeVisible()
  expect(requests[0]).toContain("独有项目材料")
  await page.keyboard.press("Control+k")
  await page.getByRole("combobox", { name: "搜索对话内容" }).fill("独特词组")
  await expect(page.getByRole("option")).toContainText("隐私内容")
  await page.keyboard.press("Escape")
  await open(page, "数据")
  await page.getByLabel("PIN", { exact: true }).fill("1234")
  await button(settings(page), "设置 PIN").click()
  await expect(button(settings(page), "清除 PIN 并解锁全部对话")).toBeVisible()
  await shot(page, "BB/pin")
  await close(page)
  await more(page, "隐私内容", "锁定对话")
  await expect(page.getByText("隐私内容")).toHaveCount(0)
  await expect(page.getByText("文中独特词组")).toHaveCount(0)
  await page.keyboard.press("Control+k")
  await page.getByRole("combobox", { name: "搜索对话内容" }).fill("独特词组")
  await expect(page.getByText("没有找到相关对话")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.reload()
  const masked = button(nav(page), "已锁定的对话")
  await masked.click()
  const pin = page.getByLabel("PIN", { exact: true })
  for (let i = 0; i < 5; i++) {
    await pin.fill("4321")
    await button(page, "解锁").click()
    await expect(pin).toHaveValue("")
  }
  await expect(pin).toBeDisabled()
  await expect(page.getByRole("alert")).toContainText("连续输错 5 次")
  await shot(page, "BB/cooldown")
  await page.keyboard.press("Escape")
  await page.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 10000
  })
  await masked.click()
  await expect(page.getByRole("alert")).toHaveText("连续输错 5 次，请等待倒计时结束后重试。")
  await expect(page.getByRole("timer")).toHaveText(/请在 (1\d|20) 秒后重试/)
  await page.reload()
  async function unlock() {
    await masked.click()
    await pin.fill("1234")
    await button(page, "解锁").click()
    await expect(page.getByText("文中独特词组").first()).toBeVisible()
  }
  await unlock()
  await page.keyboard.press("Control+k")
  await page.getByRole("combobox", { name: "搜索对话内容" }).fill("隐私内容")
  await expect(page.getByText("没有找到相关对话")).toBeVisible()
  await page.keyboard.press("Escape")
  await input(page).fill("@")
  await expect(page.getByText("观测资料.txt")).toHaveCount(0)
  await ask(page, "第二问")
  await expect(page.getByText("文中独特词组")).toHaveCount(2)
  await expect(button(page, "发送")).toBeVisible()
  expect(requests).toHaveLength(3)
  expect(requests[2]).not.toMatch(/独有项目材料|只用项目风格|观测资料|喜欢蓝紫色|关于用户/)
  await button(nav(page), "立即锁定").click()
  await expect(page.getByText("隐私内容")).toHaveCount(0)
  await unlock()
  await page.evaluate(() => {
    const now = Date.now
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
    Date.now = () => now() + 300001
    Reflect.deleteProperty(document, "visibilityState")
    document.dispatchEvent(new Event("visibilitychange"))
    Date.now = now
  })
  await expect(page.getByText("隐私内容")).toHaveCount(0)
  await unlock()
  await more(page, "隐私内容", "解除锁定")
  await expect(nav(page).getByText("已锁定", { exact: true })).toHaveCount(0)
  await expect.poll(async () => (await storage(page, "threads"))[0].custom.locked).toBeUndefined()
  await page.reload()
  await nav(page).getByText("隐私内容").click()
  await expect(page.getByText("文中独特词组")).toHaveCount(2)
})

test("500 个会话分批索引期间可输入，中英混合正文可跳转，只更新改名和新增的内容", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  api.reply = "检索样本"
  await ask(page, "种子会话")
  await waitForSavedReply(page, api.reply)
  await page.evaluate(async () => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval", "readwrite").objectStore("keyval")
      const key = (await read(store.getAllKeys())).find(k => String(k).endsWith(":threads")) as string
      const prefix = key.slice(0, -"threads".length)
      const [template] = JSON.parse(await read(store.get(key)))
      const raw = await read(store.get(prefix + "messages:" + template.remoteId))
      const rows = Array.from({ length: 500 }, (_, i) => {
        const remoteId = crypto.randomUUID()
        store.put(raw.replace("检索样本", "数据编号 Sample" + i), prefix + "messages:" + remoteId)
        return { ...template, title: "会话 " + i, remoteId }
      })
      await read(store.put(JSON.stringify(rows), key))
    } finally { db.close() }
  })
  await page.reload()
  await expect(nav(page).getByText("会话 499", { exact: true })).toBeAttached()
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, isComposing: true }))
  })
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.keyboard.press("Control+k")
  const search = page.getByRole("combobox", { name: "搜索对话内容" })
  await search.fill("编号 sample499")
  await expect(search).toHaveValue("编号 sample499")
  await expect(page.getByText("正在建立索引")).toBeVisible()
  await expect(page.getByRole("option")).toContainText("会话 499")
  await search.press("Enter")
  await expect(page.getByText("数据编号 Sample499")).toBeVisible()
  await more(page, "会话 499", "重命名")
  const rename = page.getByLabel("重命名对话")
  await rename.fill("更新标题")
  await rename.press("Enter")
  await expect(nav(page).getByText("更新标题")).toBeVisible()
  api.reply = "本次新增稻田数据"
  await ask(page, "新增问题")
  await waitForSavedReply(page, api.reply)
  await page.keyboard.press("Control+k")
  await search.fill("稻田数据")
  await expect(page.getByRole("option")).toContainText("更新标题")
  await page.keyboard.press("Escape")
  await more(page, "更新标题", "删除")
  await button(page, "确认删除").click()
  await expect(nav(page).getByText("更新标题")).toHaveCount(0)
  await page.keyboard.press("Control+k")
  await search.fill("稻田数据")
  await expect(page.getByText("没有找到相关对话")).toBeVisible()
})

test("临时对话不提取或注入，非法记忆仅提示一次，历史重开不再请求", async ({ page }) => {
  const bodies: string[] = []
  await page.route(responses, route => {
    const body = route.request().postDataJSON()
    bodies.push(route.request().postData()!)
    return route.fulfill(turn("responses", body.stream ? "模拟回复" : bodies.length === 2 ? '["蓝色偏好"]' : "无效格式"))
  })
  await setup(page, 1280, "dark", "")
  await memory(page, true)
  await ask(page, "第一个问题")
  await expect(button(page, "已更新记忆")).toBeVisible()
  await button(page, "临时聊天").click()
  await expect(page.locator("[data-slot=context-display-trigger]")).toHaveAccessibleName("约 0 / 120000 字符")
  await ask(page, "临时问题")
  await expect(page.getByText("模拟回复")).toBeVisible()
  await button(page, "退出临时聊天").click()
  expect(bodies).toHaveLength(3)
  expect(bodies[2]).not.toContain("蓝色偏好")
  expect(await storage(page, "usage")).toMatchObject([{ requests: 2 }, { threadId: "", requests: 1 }])
  expect(JSON.stringify(await storage(page, "usage"))).not.toMatch(/问题|蓝色偏好|模拟回复|sk-/)
  await ask(page, "第二个问题")
  await expect(page.getByText("无法更新记忆。")).toHaveCount(1)
  expect(bodies).toHaveLength(5)
  expect(await storage(page, "memories")).toMatchObject([{ text: "蓝色偏好" }])
  const backup = await exportAll(page)
  backup.conversations[0].title = "重复消息编号的导入"
  await restoreAll(page, backup)
  await close(page)
  await nav(page).getByText("重复消息编号的导入").click()
  await expect(page.getByText("模拟回复")).toHaveCount(2)
  await expect(button(page, "已更新记忆")).toHaveCount(0)
  await expect(page.getByText("无法更新记忆。")).toHaveCount(0)
  await page.reload()
  await nav(page).getByText("第一个问题").click()
  await expect(page.getByText("模拟回复")).toHaveCount(2)
  expect(bodies).toHaveLength(5)
})

test.describe("触屏", () => {
  test.use({ hasTouch: true })
  test("手机保留标题筛选，英文搜索、命令、用量和记忆面板宽度正常", async ({ page }) => {
    await setup(page, 390, "dark", "")
    await ask(page, "移动端会话")
    await waitForSavedReply(page, "这是模拟回答。")
    await button(page, "打开对话列表").click()
    const title = page.getByRole("searchbox", { name: "搜索对话" })
    await title.fill("模拟回答")
    await expect(page.getByText("没有找到相关对话")).toBeVisible()
    await title.fill("移动端")
    await expect(nav(page).getByText("移动端会话")).toBeVisible()
    await shot(page, "BB/mobile-sidebar")
    await button(nav(page), "搜索对话内容").tap()
    const mobileSearch = page.getByRole("combobox", { name: "搜索对话内容" })
    await mobileSearch.fill("模拟回答")
    await expect(page.getByRole("option")).toHaveAttribute("tabindex", "-1")
    await mobileSearch.fill(">切换语言")
    await page.getByRole("option", { name: "切换语言" }).tap()
    await expect(page.locator("html")).toHaveAttribute("lang", "en")
    await page.keyboard.press("Control+k")
    const search = page.getByRole("combobox", { name: "Search chats" })
    await search.fill("模拟回答")
    await expect(page.getByRole("option").locator("mark")).toHaveText("模拟回答")
    await shot(page, "BB/mobile-search")
    await search.fill(">usage")
    await page.keyboard.press("Enter")
    await expect(page.getByRole("heading", { name: "Usage", exact: true })).toBeVisible()
    await expect(page.getByText("Requests 1 · Total 0 tokens")).toBeVisible()
    await shot(page, "BB/mobile-usage")
    await page.keyboard.press("Escape")
    await expect(page.locator('[role="dialog"]')).toHaveCount(0)
    await page.keyboard.press("Control+Shift+p")
    await expect(page.getByRole("combobox", { name: "Command palette" })).toBeVisible()
    await shot(page, "BB/mobile-commands")
    await page.getByRole("option", { name: /Personalization/ }).click()
    await expect(page.getByRole("heading", { name: "Saved memories" })).toBeVisible()
    await shot(page, "BB/mobile-memories")
  })
})

test("只剩记忆也能备份，导入确认前不参与提取和上下文，确认后计入长度预检", async ({ page }) => {
  const requests: string[] = []
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    return route.fulfill(turn("responses", route.request().postDataJSON().stream ? "记录已处理" : "[]"))
  })
  await setup(page, 1280, "light", "")
  await memory(page, true)
  await open(page, "数据")
  const entry = { id: "old", text: "外部记忆词组", source: "-1", created: 1, review: false }
  const upload = (n: number) => page.getByLabel("选择对话备份").setInputFiles({
    name: "记忆.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      format: "new-api-chat/1", conversations: [], memories: Array(n).fill(entry),
    })),
  })
  await upload(1)
  await expect(button(page, "导出全部对话")).toBeEnabled()
  await upload(100)
  await expect(settings(page).getByRole("alert")).toContainText("导入后记忆将超过 100 条")
  await close(page)
  const backup = await exportAll(page)
  expect(backup.conversations).toEqual([])
  expect(backup.memories).toMatchObject([{ review: true, text: entry.text, source: "-1" }])
  await close(page)
  const usage = page.locator("[data-slot=context-display-trigger]")
  await expect(usage).toHaveAccessibleName("约 0 / 120000 字符")
  await ask(page, "未确认")
  await expect.poll(() => requests.length).toBe(2)
  expect(requests.join("")).not.toContain(entry.text)
  await open(page, "个性化")
  await expect(settings(page)).toContainText("待确认 · " + entry.text)
  await shot(page, "BB/review")
  await button(settings(page), "编辑").click()
  await button(settings(page), "保存").click()
  await expect(settings(page)).not.toContainText("待确认")
  await close(page)
  await button(nav(page), "新对话").click()
  const length = ("关于用户：\n- " + entry.text).length
  await expect(usage).toHaveAccessibleName("约 " + length + " / 120000 字符")
  await ask(page, "文".repeat(120000))
  const warning = page.getByRole("alertdialog", { name: "上下文过长" })
  await expect(warning).toContainText(String(120000 + length))
  await button(warning, "取消").click()
  expect(requests).toHaveLength(2)
  await ask(page, "已确认")
  await expect.poll(() => requests.length).toBe(4)
  expect(requests[2]).toContain(entry.text)
  expect(requests[3]).toContain(entry.text)
})

test("等待答复时已经入账且不能新锁定，打开的用量面板实时反映后续完成的请求", async ({ page }) => {
  const gate = latch()
  let count = 0
  await page.route(responses, async route => {
    if (++count === 2) await gate.ready
    await route.fulfill({ json: { ...turn("responses", count === 1 ? [question] : "汇总完毕").json,
      usage: { input_tokens: 5, output_tokens: 3 } } })
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox", { name: /当前模型/ }).click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "等待用户确认")
  await expect(page.getByText("允许联网核实价格吗？", { exact: true })).toBeVisible()
  expect(await storage(page, "usage")).toMatchObject([{ requests: 1, input: 5, output: 3 }])
  const row = nav(page).locator('[data-slot="aui_thread-list-item"]')
  await row.hover()
  await button(row, "更多操作").click()
  const lock = page.getByRole("menuitem", { name: "锁定对话", exact: true })
  await expect(lock).toBeDisabled()
  await page.keyboard.press("Escape")
  await button(page, "拒绝").click()
  await expect.poll(() => count).toBe(2)
  await page.keyboard.press("Control+Shift+p")
  await page.getByRole("option", { name: "设置 · 用量" }).click()
  await expect(settings(page)).toContainText("请求数 1 · 合计 8 token")
  gate.release()
  await expect(settings(page)).toContainText("请求数 2 · 合计 16 token")
  await close(page)
  await waitForSavedReply(page, "汇总完毕")
  await row.hover()
  await button(row, "更多操作").click()
  await expect(lock).toBeEnabled()
})

test("发送预检分别报告项目与记忆读取失败，保留草稿，不发送请求", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  await memory(page, true)
  await button(nav(page), "新建项目").click()
  await page.getByLabel("项目名称").fill("预检项目")
  await button(page, "创建项目").click()
  await expect(page.getByRole("heading", { name: "预检项目" })).toBeVisible()
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (key) {
      if (String(key).endsWith(":" + document.body.dataset.failRead)) throw new DOMException("unavailable")
      return get.call(this, key)
    }
  })
  for (const [key, title] of [["projects", "无法读取项目资料"], ["memories", "无法读取本机记忆"]]) {
    await page.evaluate(key => { document.body.dataset.failRead = key }, key)
    await ask(page, "需要保留的草稿")
    const dialog = page.getByRole("alertdialog", { name: title })
    await expect(dialog).toBeVisible()
    if (key === "memories") await shot(page, "BB/memory-read-error")
    await button(dialog, "取消").click()
    await expect(input(page)).toHaveValue("需要保留的草稿")
  }
  await page.keyboard.press("Control+Shift+p")
  await page.getByRole("option", { name: "切换语言" }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await input(page).press("Enter")
  await expect(page.getByRole("alertdialog", { name: "Can’t read saved memories" })).toBeVisible()
  expect(api.chats).toHaveLength(0)
})
