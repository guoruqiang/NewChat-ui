import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { button, edit, openFile, panel, pick, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { home, site, test, waitForSavedReply } from "./mock-api"
import { ask, latch, question, responses, setup, shot, turn } from "./task-fixtures"

async function work(page: Page) {
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("combobox", { name: /当前模型.*中$/ })).toBeVisible()
}

async function savedTask(page: Page) {
  return page.evaluate(async () => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const storage = db.transaction("keyval").objectStore("keyval")
      const keys = (await read(storage.getAllKeys())).filter(k => String(k).includes(":messages:"))
      if (keys.length !== 1) return
      const { messages, headId } = JSON.parse(await read(storage.get(keys[0])))
      if (messages.length !== 2) return
      const [user, { parentId, message }] = messages
      const data = message.content[0].data
      return {
        threadId: String(keys[0]).split(":messages:")[1], taskThread: data.threadId, headId, messageId: message.id,
        question: user.message.content[0].text, linked: parentId === user.message.id, phase: data.phase,
        text: message.content.at(-1).text, status: message.status.type, reason: message.status.reason,
      }
    } finally { db.close() }
  })
}

test("中强度任务切走后继续流式写入原会话，完成后刷新保留未读，点击提醒回到原文", async ({ page, api }) => {
  // 保留模拟服务器的请求和结束事件，在同一响应流中逐次放行两个新分片。
  api.reply = "结果为 25 元。"
  await page.addInitScript(endpoint => {
    const original = window.fetch
    window.fetch = async (...args) => {
      const response = await original(...args)
      if (response.url !== endpoint) return response
      const final = await response.text()
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          const emit = (delta: string) => controller.enqueue(encoder.encode(
            "data: " + JSON.stringify({ type: "response.output_text.delta", delta }) + "\n\n",
          ))
          emit("开始核算。")
          window.addEventListener("next-fragment", () => emit("运费已计入。"), { once: true })
          window.addEventListener("finish-stream", () => {
            controller.enqueue(encoder.encode(final))
            controller.close()
          }, { once: true })
        },
      }), { headers: response.headers })
    }
  }, responses)
  await setup(page, 1280, "light", "")
  await work(page)
  await ask(page, "核对费用")
  await expect(page.getByText("开始核算。")).toBeVisible()
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await expect(page.getByRole("button", { name: /核对费用.*正在回复/ })).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  await button(page, "任务提醒").click()
  const menu = page.getByRole("menu")
  await expect(menu.getByText("运行中")).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "核对费用" })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event("next-fragment")))
  const partial = "开始核算。运费已计入。"
  await expect.poll(() => savedTask(page)).toMatchObject({ text: partial, question: "核对费用", status: "incomplete", linked: true })
  const checkpoint = (await savedTask(page))!
  expect(checkpoint.taskThread).toBe(checkpoint.threadId)
  expect(checkpoint.headId).toBe(checkpoint.messageId)
  await expect(page.getByText(partial)).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("finish-stream")))
  await waitForSavedReply(page, partial + api.reply)
  await expect.poll(() => savedTask(page)).toEqual({ ...checkpoint, text: partial + api.reply, phase: "completed", status: "complete", reason: "unknown" })
  expect(api.chats).toHaveLength(1)
  expect(JSON.parse(api.chats[0])).toMatchObject({ stream: true, store: false, reasoning: { effort: "medium" } })
  expect(api.chats[0]).toContain("update_plan")
  await expect(menu.getByText("已完成")).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /未读.*核对费用/ })).toBeVisible()
  await shot(page, "AY/complete-1280")
  await expect(page).toHaveTitle("(1) " + site.name)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: /未读.*核对费用/ })).toBeVisible()
  await expect(page.locator("aside").getByText("核对费用")).toHaveCSS("font-weight", "600")
  await page.reload()
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "任务提醒").click()
  await menu.getByRole("menuitem", { name: "核对费用" }).click()
  await expect(page.getByText(partial + api.reply)).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  await expect(button(page, "核对费用")).toBeVisible()
  await button(page, "任务提醒").click()
  await expect(menu.getByText("暂无提醒")).toBeVisible()
  expect(api.chats).toHaveLength(1)
})

test("待答、完成、失败、运行中分别分组，全部已读保留待答，手机点击回到原任务", async ({ page }) => {
  const pending = latch()
  const failed = latch()
  const done = latch()
  const calls: string[] = []
  await page.route(responses, async route => {
    const raw = route.request().postData()!
    const input = JSON.parse(raw).input.at(-1)
    calls.push(raw)
    if (input.content === "先询问我") return route.fulfill(turn("responses", [question]))
    if (input.content === "查询价格") {
      await failed.ready
      return route.fulfill({ status: 429, json: { error: { message: "模拟限流 sk-hidden" } } })
    }
    if (input.content === "核对表格") await done.ready
    if (input.content === "整理资料") await pending.ready
    return route.fulfill(turn("responses", input.content === "核对表格" ? "核对完毕" : "已收到决定"))
  })
  await setup(page, 1280, "dark", "")
  await work(page)
  await ask(page, "先询问我")
  await expect(button(page, "确认并继续")).toBeVisible()
  const sidebar = page.getByRole("navigation", { name: "对话列表" })
  await expect(sidebar.getByRole("img", { name: "待你回复" })).toBeVisible()
  await expect(page).toHaveTitle("(1) " + site.name)
  for (const prompt of ["查询价格", "核对表格", "整理资料"]) {
    await button(page, "新对话").click()
    await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
    await ask(page, prompt)
    await expect(sidebar.getByRole("button", { name: new RegExp(prompt + ".*正在回复") })).toBeVisible()
  }
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  failed.release()
  done.release()
  await waitForSavedReply(page, "核对完毕")
  await expect(page).toHaveTitle("(3) " + site.name)
  await expect(sidebar.getByRole("img", { name: "失败" })).toBeVisible()
  await expect(button(page, "任务提醒")).toHaveAttribute("aria-description", "待处理对话 · 3")
  const menu = page.getByRole("menu")
  for (const width of [1280, 390]) {
    if (width === 390) {
      await page.setViewportSize({ width, height: 844 })
      await button(page, "打开对话列表").click()
    }
    await button(page, "任务提醒").click()
    for (const [label, title] of [["待你回复", "先询问我"], ["运行中", "整理资料"], ["已完成", "核对表格"], ["失败", "查询价格"]]) {
      await expect(menu.getByRole("group", { name: label }).getByRole("menuitem", { name: title })).toBeVisible()
    }
    await expect(menu.getByText("仅在本页面打开时提醒。")).toBeVisible()
    await shot(page, "AY/inbox-" + width)
    if (width === 1280) await page.keyboard.press("Escape")
  }
  await menu.getByRole("menuitem", { name: "全部标为已读" }).click()
  await expect(page).toHaveTitle("(1) " + site.name)
  await expect(sidebar.getByText("未读")).toHaveCount(0)
  await button(page, "任务提醒").click()
  await expect(menu.getByText("已完成")).toHaveCount(0)
  await expect(menu.getByRole("menuitem", { name: "全部标为已读" })).toBeDisabled()
  await menu.getByRole("menuitem", { name: "先询问我" }).click()
  await expect(page.getByRole("dialog", { name: site.name })).toBeHidden()
  await button(page, "确认并继续").click()
  await expect(page.getByText("已收到决定")).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  await button(page, "打开对话列表").click()
  await button(page, "任务提醒").click()
  await menu.getByRole("menuitem", { name: "查询价格" }).click()
  await expect(page.getByRole("alert")).toContainText("HTTP 429 模拟限流 [已隐藏]")
  await expect(page.getByText(/sk-hidden/)).toHaveCount(0)
  await button(page, "打开对话列表").click()
  await sidebar.getByText("整理资料").click()
  await button(page, "全部停止").click()
  pending.release()
  await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  expect(calls).toHaveLength(5)
  expect(calls[4]).toContain("已确认")
})

type NoticeLog = { requested: number; focused: number; shown: { title: string; body: string; tag: string }[] }

async function mockNotifications(page: Page, permission: "granted" | "denied") {
  await page.addInitScript(result => {
    const log: NoticeLog = { requested: 0, focused: 0, shown: [] }
    class BrowserNotification {
      static log = log
      static permission: NotificationPermission = "default"
      static async requestPermission() {
        log.requested++
        return this.permission = result
      }
      onclick!: () => void
      constructor(title: string, options: { body: string; tag: string }) {
        log.shown.push({ title, ...options })
        window.addEventListener("open-note", () => this.onclick(), { once: true })
      }
    }
    Object.defineProperty(window, "Notification", { value: BrowserNotification })
    window.focus = () => { log.focused++ }
  }, permission)
}

const notices = (page: Page) => page.evaluate(() => (Notification as typeof Notification & { log: NoticeLog }).log)

async function visibility(page: Page, state: DocumentVisibilityState) {
  await page.evaluate(value => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value })
    Object.defineProperty(document, "hidden", { configurable: true, value: value === "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
  }, state)
}

async function general(page: Page) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, "通用")
}

test("仅主动开启时请求权限，拒绝后不再询问，站内未读可用且删除后消失", async ({ page, api }) => {
  await mockNotifications(page, "denied")
  await page.goto(home)
  const settings = await general(page)
  await button(settings, "通知，停用").click()
  expect((await notices(page)).requested).toBe(0)
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await expect(settings.getByText("浏览器已拒绝通知")).toBeVisible()
  await shot(page, "AY/denied-1280")
  await button(settings, "关闭").click()
  await general(page)
  await expect(settings.getByText("浏览器已拒绝通知")).toBeVisible()
  await expect(settings.getByRole("button", { name: /^通知/ })).toHaveCount(0)
  await button(settings, "关闭").click()
  await visibility(page, "hidden")
  await ask(page, "普通答复")
  await waitForSavedReply(page, api.reply)
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await visibility(page, "visible")
  const bell = button(page, "任务提醒")
  await expect(bell).toHaveAttribute("aria-description", "待处理对话 · 1")
  await bell.click()
  await expect(page.getByRole("menuitem", { name: "普通答复" })).toBeVisible()
  await page.keyboard.press("Escape")
  await button(page, "更多操作").click()
  await page.getByRole("menuitem", { name: "删除" }).click()
  await button(page, "确认删除").click()
  await expect(page).toHaveTitle(site.name)
  await expect(bell).not.toHaveAttribute("aria-description")
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith(":unread")))).toEqual([])
  expect(await notices(page)).toEqual({ requested: 1, focused: 0, shown: [] })
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).not.toContain("update_plan")
})

test("前台和临时聊天不发系统通知，后台完成只弹一次并可从临时聊天跳回，标题已脱敏", async ({ page }) => {
  await mockNotifications(page, "granted")
  const hold = latch()
  const calls: string[] = []
  const prompt = "对比价格 sk-private"
  await page.route(responses, async route => {
    const text = route.request().postDataJSON().input.at(-1).content
    calls.push(text)
    if (text === prompt) await hold.ready
    return route.fulfill(turn("responses", text === prompt ? "原会话费用已核实" : text + "答复"))
  })
  await page.goto(home)
  const settings = await general(page)
  for (const [from, to] of [["停用", "开启"], ["开启", "停用"], ["停用", "开启"]]) {
    await button(settings, "通知，" + from).click()
    await page.getByRole("menuitemradio", { name: to }).click()
    await expect(button(settings, "通知，" + to)).toBeVisible()
  }
  await button(settings, "关闭").click()
  await ask(page, "前台提问")
  await waitForSavedReply(page, "前台提问答复")
  await expect(page).toHaveTitle(site.name)
  await button(page, "新对话").click()
  await work(page)
  await ask(page, prompt)
  await expect(page.getByRole("button", { name: /对比价格.*正在回复/ })).toBeVisible()
  await button(page, "新对话").click()
  await button(page, "临时聊天").click()
  await visibility(page, "hidden")
  await ask(page, "临时消息")
  await expect(page.getByText("临时消息答复")).toBeVisible()
  await work(page)
  await ask(page, "临时任务")
  await expect(page.getByText("临时任务答复")).toBeVisible()
  expect(await notices(page)).toEqual({ requested: 1, focused: 0, shown: [] })
  await expect(page).toHaveTitle(site.name)
  hold.release()
  await waitForSavedReply(page, "原会话费用已核实")
  await expect(page).toHaveTitle("(1) " + site.name)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(":unread"))!)!))
  const ids = Object.keys(saved)
  expect(ids).toHaveLength(1)
  expect(saved[ids[0]]).toBe("done")
  expect((await notices(page)).shown).toEqual([{ title: "已完成", body: "对比价格 [已隐藏]", tag: ids[0] }])
  await visibility(page, "visible")
  await expect(page).toHaveTitle("(1) " + site.name)
  await page.evaluate(() => window.dispatchEvent(new Event("open-note")))
  await expect(page.getByText("原会话费用已核实")).toBeVisible()
  await expect(button(page, "退出临时聊天")).toHaveCount(0)
  await expect(page).toHaveTitle(site.name)
  expect((await notices(page)).focused).toBe(1)
  expect(calls).toEqual(["前台提问", prompt, "临时消息", "临时任务"])
})

test("后台待答和失败各弹一次，答复后保留上游状态和重试操作", async ({ page }) => {
  await mockNotifications(page, "granted")
  const hold = latch()
  let calls = 0
  await page.route(responses, async route => {
    if (!calls++) {
      await hold.ready
      return route.fulfill(turn("responses", [question]))
    }
    return route.fulfill({ status: 429, json: { error: { message: "渠道忙 sk-hidden" } } })
  })
  await page.goto(home)
  const settings = await general(page)
  await button(settings, "通知，停用").click()
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await button(settings, "关闭").click()
  await work(page)
  await ask(page, "核实价格")
  await expect(page.getByRole("button", { name: /核实价格.*正在回复/ })).toBeVisible()
  await visibility(page, "hidden")
  hold.release()
  await expect(button(page, "确认并继续")).toBeVisible()
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "确认并继续").click()
  await expect(page.getByRole("alert")).toContainText("HTTP 429 渠道忙 [已隐藏]")
  await expect(button(page, "重试")).toBeVisible()
  await expect(page).toHaveTitle("(1) " + site.name)
  const { shown } = await notices(page)
  expect(shown).toEqual([
    { title: "待你回复", body: "核实价格", tag: expect.any(String) },
    { title: "失败", body: "核实价格", tag: shown[0].tag },
  ])
  await visibility(page, "visible")
  await expect(page).toHaveTitle(site.name)
  expect(calls).toBe(2)
})

test("浏览器没有通知接口，通用页隐藏入口，仍可由侧栏进入并清除未读", async ({ page, api }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, "Notification") })
  await page.goto(home)
  const settings = await general(page)
  await expect(settings.getByRole("button", { name: /^通知/ })).toHaveCount(0)
  await button(settings, "关闭").click()
  await visibility(page, "hidden")
  await ask(page, "需要阅读的答复")
  await waitForSavedReply(page, api.reply)
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await visibility(page, "visible")
  await page.getByRole("button", { name: /未读.*需要阅读的答复/ }).click()
  await expect(page.getByText(api.reply)).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  expect(api.chats).toHaveLength(1)
})

test("失败未读刷新后仍列为失败，打开后清除未读", async ({ page }) => {
  const hold = latch()
  let count = 0
  await page.route(responses, async route => {
    count++
    await hold.ready
    return route.fulfill({ status: 429, json: { error: { message: "请求限流" } } })
  })
  await page.goto(home)
  await work(page)
  await ask(page, "后台统计")
  await expect(page.getByRole("button", { name: /后台统计.*正在回复/ })).toBeVisible()
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  hold.release()
  await expect(page).toHaveTitle("(1) " + site.name)
  await expect.poll(() => savedTask(page)).toMatchObject({ phase: "failed", status: "incomplete", reason: "error" })
  await page.reload()
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "任务提醒").click()
  const menu = page.getByRole("menu")
  await expect(menu.getByText("已完成")).toHaveCount(0)
  await menu.getByRole("group", { name: "失败" }).getByRole("menuitem", { name: /未读.*后台统计/ }).click()
  await expect(page.getByRole("alert")).toContainText("HTTP 429 请求限流")
  await expect(page).toHaveTitle(site.name)
  expect(count).toBe(1)
})

test("排队的下一问执行中保留首轮未读，打开并停止后不重复提醒", async ({ page }) => {
  const first = latch()
  const second = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    prompts.push(route.request().postDataJSON().input.at(-1).content)
    await (prompts.length === 1 ? first : second).ready
    await route.fulfill(turn("responses", "核对完毕"))
  })
  await page.goto(home)
  await work(page)
  await ask(page, "核对试卷")
  await page.locator("[data-chat-input]").fill("再核对答案")
  await button(page, "排队作为下一问").click()
  await expect(page.locator("[data-slot=message-queue] li")).toContainText("再核对答案")
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  first.release()
  await expect.poll(() => prompts).toEqual(["核对试卷", "再核对答案"])
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "任务提醒").click()
  await page.getByRole("group", { name: "运行中" }).getByRole("menuitem", { name: /未读.*核对试卷/ }).click()
  await expect(page.getByText("核对完毕")).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  await button(page, "全部停止").click()
  second.release()
  await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible()
  await expect(page).toHaveTitle(site.name)
  expect(prompts).toHaveLength(2)
})

for (const state of ["忙碌", "草稿", "附件", "编辑问题", "成果稿"]) {
  test("通知点击保留临时聊天，退出后显示目标会话 · " + state, async ({ page }) => {
    await mockNotifications(page, "granted")
    const hold = latch()
    const temp = latch()
    const prompts: string[] = []
    await page.route(responses, async route => {
      const input = route.request().postDataJSON().input.at(-1)
      const prompt = input.type === "function_call_output" ? input.call_id : input.content
      prompts.push(prompt)
      await (prompt === "原会话" ? hold : temp).ready
      if (state === "成果稿" && prompt === "临时提问") {
        return route.fulfill(turn("responses", [writeFile("报告.md", "create", "# 报告")]))
      }
      await route.fulfill(turn("responses", prompt === "create" ? "报告可用" : prompt + "完整答复"))
    })
    await page.goto(home)
    const settings = await general(page)
    await button(settings, "通知，停用").click()
    await page.getByRole("menuitemradio", { name: "开启" }).click()
    await button(settings, "关闭").click()
    await ask(page, "原会话")
    await expect(page.getByRole("button", { name: /原会话.*正在回复/ })).toBeVisible()
    await button(page, "新对话").click()
    await button(page, "临时聊天").click()
    const exit = button(page, "退出临时聊天")
    await expect(exit).toBeVisible()
    const editor = page.getByRole("textbox", { name: "编辑问题" })
    if (state === "编辑问题") {
      temp.release()
      await ask(page, "临时提问")
      await expect(page.getByText("临时提问完整答复")).toBeVisible()
      await page.locator('[data-role="user"]').hover()
      await button(page, "编辑").click()
      await editor.fill("还没重新发送")
    } else if (state === "成果稿") {
      temp.release()
      await work(page)
      await ask(page, "临时提问")
      await expect(page.getByText("报告可用")).toBeVisible()
      await openFile(page, "报告.md")
      await edit(page).fill("暂存的报告")
      await button(page, "右侧栏").click()
      await expect(panel(page)).toHaveCount(0)
    } else if (state === "忙碌") {
      await ask(page, "临时提问")
      await expect(exit).toBeDisabled()
    } else if (state === "附件") await pick(page, ["未发送.txt", "留在当前临时对话"])
    else await page.locator("[data-chat-input]").fill("保留我的草稿")
    await visibility(page, "hidden")
    hold.release()
    await waitForSavedReply(page, "原会话完整答复")
    await expect(page).toHaveTitle("(1) " + site.name)
    await visibility(page, "visible")
    await page.evaluate(() => window.dispatchEvent(new Event("open-note")))
    await expect(exit).toBeVisible()
    expect((await notices(page)).focused).toBe(1)
    await expect(page).toHaveTitle("(1) " + site.name)
    if (state === "编辑问题") {
      await expect(editor).toHaveValue("还没重新发送")
    } else if (state === "成果稿") {
      await openFile(page, "报告.md")
      await expect(edit(page)).toHaveValue("暂存的报告")
    } else if (state === "忙碌") {
      temp.release()
      await expect(page.getByText("临时提问完整答复")).toBeVisible()
    } else if (state === "附件") await expect(page.getByText("未发送.txt").first()).toBeVisible()
    else await expect(page.locator("[data-chat-input]")).toHaveValue("保留我的草稿")
    await exit.click()
    await expect(page.getByText("原会话完整答复")).toBeVisible()
    await expect(page).toHaveTitle(site.name)
    if (state === "成果稿") expect(prompts).toEqual(["原会话", "临时提问", "create"])
    else expect(prompts).toEqual(state === "忙碌" || state === "编辑问题" ? ["原会话", "临时提问"] : ["原会话"])
  })
}

for (const failure of ["申请权限", "创建通知"]) {
  test(failure + "出错时不冒充拒绝、不改偏好，站内未读可用", async ({ page, api }) => {
    await page.addInitScript(phase => {
      Object.defineProperty(window, "Notification", { value: class {
        static permission = phase === "申请权限" ? "default" : "granted"
        static async requestPermission() { throw new Error("unavailable") }
        constructor() { throw new Error("unavailable") }
      } })
    }, failure)
    await page.goto(home)
    const explanation = "浏览器通知暂不可用，仍可在铃铛中查看提醒。"
    if (failure === "申请权限") {
      const settings = await general(page)
      await button(settings, "通知，停用").click()
      await page.getByRole("menuitemradio", { name: "开启" }).click()
      await expect(settings.getByRole("alert")).toHaveText(explanation)
      await expect(settings.getByText("浏览器已拒绝通知")).toHaveCount(0)
      await button(settings, "关闭").click()
    }
    await visibility(page, "hidden")
    await ask(page, "后台消息")
    await waitForSavedReply(page, api.reply)
    await expect(page).toHaveTitle("(1) " + site.name)
    await button(page, "任务提醒").click()
    await expect(page.getByRole("menuitem", { name: /未读.*后台消息/ })).toBeVisible()
    await expect(page.getByRole("alert")).toHaveText(explanation)
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.endsWith(":feature:notify")))).toEqual([])
    expect(api.chats).toHaveLength(1)
  })
}

test("390 像素长站名的抽屉中铃铛与关闭按钮不重叠，站点停用系统通知仍保留铃铛", async ({ page }) => {
  const name = "西北农林科技大学课程教学与科研智能问答服务平台"
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, siteName: name, features: { notify: false } } }))
  await mockNotifications(page, "granted")
  await setup(page, 390, "light", "")
  const settings = await general(page)
  await expect(settings.getByRole("button", { name: /^通知/ })).toHaveCount(0)
  await button(settings, "关闭").click()
  await button(page, "打开对话列表").click()
  const drawer = page.getByRole("dialog", { name })
  const bell = button(drawer, "任务提醒")
  await expect(bell).toBeVisible()
  const bounds = (await bell.boundingBox())!
  expect(bounds.x + bounds.width).toBeLessThan((await button(drawer, "关闭").boundingBox())!.x)
  await shot(page, "AY/drawer-390")
  await bell.click()
  await expect(page.getByText("暂无提醒")).toBeVisible()
})

test("两个标签页依次写入未读，打开一个会话不覆盖另一项", async ({ page, context, api }) => {
  const other = await context.newPage()
  for (const current of [page, other]) {
    await current.goto(home)
    await expect(current.getByRole("combobox")).toBeVisible()
    await visibility(current, "hidden")
  }
  api.reply = "第一份答复"
  await ask(page, "第一份提问")
  await waitForSavedReply(page, api.reply)
  api.reply = "第二份答复"
  await ask(other, "第二份提问")
  await waitForSavedReply(other, api.reply)
  const unread = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.endsWith(":unread"))
    return key ? JSON.parse(localStorage.getItem(key)!) as Record<string, string> : {}
  })
  expect(Object.values(await unread())).toEqual(["done", "done"])
  await visibility(page, "visible")
  await expect(page).toHaveTitle(site.name)
  expect(Object.values(await unread())).toEqual(["done"])
  await visibility(other, "visible")
  await expect(other).toHaveTitle(site.name)
  expect(await unread()).toEqual({})
  expect(api.chats).toHaveLength(2)
  await other.close()
})

test("另一标签页产生新答复后，从已有会话列表打开也清除未读", async ({ page, context, api }) => {
  await page.goto(home)
  await ask(page, "跨页提问")
  await waitForSavedReply(page, api.reply)
  const other = await context.newPage()
  await other.goto(home)
  const thread = other.getByRole("button", { name: /跨页提问/ })
  await expect(thread).toBeVisible()
  await visibility(page, "hidden")
  api.reply = "另一页的新答复"
  await ask(page, "跟进提问")
  await waitForSavedReply(page, api.reply)
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "任务提醒").click()
  const inbox = page.locator("[data-slot=background-inbox]")
  await expect(inbox).toContainText("跨页提问")
  await visibility(other, "visible")
  await thread.click()
  await expect(other.getByText(api.reply)).toBeVisible()
  await expect.poll(() => other.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith(":unread")))).toEqual([])
  await expect(page).toHaveTitle(site.name)
  await expect(inbox).toContainText("暂无提醒")
  await other.reload()
  await expect(thread).toBeVisible()
  await expect(other).toHaveTitle(site.name)
  expect(api.chats).toHaveLength(2)
  await other.close()
})

test("停留在旧回答的标签重新可见时不能把新结果误标已读", async ({ page, context, api }) => {
  await page.goto(home)
  await ask(page, "同一份提问")
  await waitForSavedReply(page, api.reply)
  const other = await context.newPage()
  await other.goto(home)
  await other.getByRole("button", { name: /同一份提问/ }).click()
  await expect(other.getByText(api.reply)).toBeVisible()
  await visibility(other, "hidden")
  await visibility(page, "hidden")
  api.reply = "其他标签旧快照没有新正文"
  await ask(page, "新问")
  await waitForSavedReply(page, api.reply)
  await expect(page).toHaveTitle("(1) " + site.name)
  await visibility(other, "visible")
  await expect(other.getByText(api.reply)).toHaveCount(0)
  await expect(other).toHaveTitle("(1) " + site.name)
  expect(await other.evaluate(() => Object.keys(localStorage).some(key => key.endsWith(":unread")))).toBe(true)
  await visibility(page, "visible")
  await expect(other).toHaveTitle(site.name)
  await other.close()
})

for (const interrupted of [false, true]) test(interrupted ? "同一消息和中断阶段的旧检查点不能读掉新断流结果" :
  "同一消息的旧任务检查点重新可见不能消除另一页的新结果", async ({ page, context }) => {
  let calls = 0
  await page.route(responses, route => {
    if (!calls++) return route.fulfill(turn("responses", [question]))
    if (interrupted) return route.fulfill({ contentType: "text/event-stream",
      body: 'data: {"type":"response.output_text.delta","delta":"核对时断流"}\n\n' })
    return route.fulfill(turn("responses", "已核对新结果"))
  })
  await page.goto(home)
  await work(page)
  await ask(page, "核对任务状态")
  await expect(button(page, "确认并继续")).toBeVisible()
  await expect.poll(async () => (await savedTask(page))?.phase).toBe("interrupted")
  const old = await savedTask(page)
  const other = await context.newPage()
  await other.goto(home)
  await other.locator('[data-slot="aui_thread-list-item"]:visible').first().click()
  await expect(button(other, "从已保存步骤继续")).toBeVisible()
  await visibility(other, "hidden")
  await visibility(page, "hidden")
  await button(page, "确认并继续").click()
  if (interrupted) {
    await expect.poll(() => savedTask(page)).toMatchObject({ phase: "interrupted", text: "核对时断流" })
    await expect(button(page, "从已保存步骤继续")).toBeVisible()
    await expect(other.getByText("核对时断流")).toHaveCount(0)
  } else {
    await waitForSavedReply(page, "已核对新结果")
    await expect.poll(async () => (await savedTask(page))?.phase).toBe("completed")
  }
  expect((await savedTask(page))?.messageId).toBe(old!.messageId)
  await expect(other).toHaveTitle("(1) " + site.name)
  await visibility(other, "visible")
  await expect(button(other, "从已保存步骤继续")).toBeVisible()
  await button(other, "任务提醒").click()
  await expect(other.getByRole("menuitem", { name: /核对任务状态/ })).toBeVisible()
  await expect(other).toHaveTitle("(1) " + site.name)
  await visibility(page, "visible")
  await expect(other).toHaveTitle(site.name)
  expect(calls).toBe(2)
  await other.close()
})
