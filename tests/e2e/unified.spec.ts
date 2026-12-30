import { expect, type Page } from "@playwright/test"
import { home, site, test, waitForSavedReply } from "./mock-api"
import { openComposerMenu, selectCategory } from "./controls"
import { button, restoreAll } from "./artifact-fixtures"
import { ask, completions, latch, responses, setup, shot, turn } from "./task-fixtures"

async function effort(page: Page, name: string) {
  await page.getByRole("combobox", { name: /当前模型/ }).click()
  await page.getByRole("radio", { name, exact: true }).click()
  await page.keyboard.press("Escape")
}

async function settings(page: Page, tab: "模型" | "通用" | "数据") {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, tab)
}

for (const protocol of ["responses", "chat"] as const) {
  const endpoint = protocol === "responses" ? responses : completions
  test("轻度的完整普通请求、中、Ultra 和标签返回 " + protocol, async ({ page }) => {
    const bodies: string[] = []
    await page.route(endpoint, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn(protocol, "收到第" + bodies.length + "问"))
    })
    await setup(page, protocol === "chat" ? 390 : 1280, "dark", "")
    const picker = page.getByRole("combobox", { name: /当前模型/ })
    await expect(picker).toHaveAccessibleName("当前模型 GPT-6.3 Astra 轻度")
    await picker.click()
    await expect(page.getByRole("radio")).toHaveText(["轻度", "中", "高", "极高"])
    await page.keyboard.press("Escape")
    const dialog = await settings(page, "模型")
    const tools = dialog.getByRole("group", { name: "工具", exact: true })
    for (const name of ["联网搜索", "计算器", "字数统计", "图像生成"]) {
      await tools.getByRole("switch", { name, exact: true }).click()
    }
    await button(dialog, "编辑模型 " + site.defaultModel).click()
    await dialog.getByLabel("对话接口").selectOption(protocol)
    const ultra = dialog.getByRole("checkbox", { name: "Ultra" })
    await expect(ultra).not.toBeChecked()
    await ultra.check()
    await button(dialog, "保存模型").click()
    await button(dialog, "关闭").click()
    await ask(page, "普通问题")
    await waitForSavedReply(page, "收到第1问")
    const messages = [{ role: "user", content: "普通问题" }]
    const base = { model: site.defaultModel, stream: true, store: false }
    expect(bodies.map(body => JSON.parse(body))).toEqual([protocol === "responses"
      ? { ...base, input: messages, reasoning: { effort: "low", summary: "auto" } }
      : { ...base, stream_options: { include_usage: true }, messages, reasoning_effort: "low" }])
    await picker.click()
    await expect(page.getByRole("radio")).toHaveText(["轻度", "中", "高", "极高", "Ultra"])
    await shot(page, "AW/effort-" + protocol)
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    // 思考强度已在模型按钮上显示，输入框不再重复标出工作模式。
    await expect(picker).toHaveAccessibleName("当前模型 GPT-6.3 Astra 中")
    await expect(button(page, "返回聊天")).toHaveCount(0)
    await expect(page.locator(".chat-composer")).not.toContainText(/工作|额外消耗额度/)
    await ask(page, "逐步核实")
    await waitForSavedReply(page, "收到第2问")
    await expect(page.locator("[data-slot=run-activity]")).toBeVisible()
    expect(bodies[1]).toContain("update_plan")
    expect(bodies[1]).toContain("只有用户明确要求时才分派子任务")
    await shot(page, "AW/work-" + protocol)
    await effort(page, "轻度")
    await expect(picker).toHaveAccessibleName("当前模型 GPT-6.3 Astra 轻度")
    await ask(page, "再问一句")
    await waitForSavedReply(page, "收到第3问")
    expect(bodies).toHaveLength(3)
    expect(bodies[2]).not.toContain("update_plan")
    await effort(page, "Ultra")
    await ask(page, "交叉核实")
    await waitForSavedReply(page, "收到第4问")
    const last = JSON.parse(bodies[3])
    expect(protocol === "chat" ? last.reasoning_effort : last.reasoning.effort).toBe("ultra")
    expect(bodies[3]).toContain("可以在有利时主动分派独立子任务")
    expect(bodies).toHaveLength(4)
  })
}

test("无推理与无工具的模型都走普通聊天，编程入口说明缺少工具", async ({ page, api }) => {
  await page.goto(home)
  await effort(page, "中")
  for (const capability of ["推理与思考强度", "工具调用"]) {
    const dialog = await settings(page, "模型")
    await button(dialog, "编辑模型 " + site.defaultModel).click()
    await dialog.getByRole("switch", { name: "推理与思考强度" }).click()
    if (capability === "工具调用") await dialog.getByRole("switch", { name: /^工具调用/ }).click()
    await button(dialog, "保存模型").click()
    await button(dialog, "关闭").click()
    await expect(button(page, "返回聊天")).toHaveCount(0)
    await page.getByRole("combobox").click()
    await expect(page.getByRole("radio")).toHaveCount(capability === "推理与思考强度" ? 0 : 4)
    await page.keyboard.press("Escape")
    api.reply = "已关闭" + capability
    await ask(page, capability)
    await waitForSavedReply(page, api.reply)
  }
  expect(api.chats).toHaveLength(2)
  expect(api.chats.join("")).not.toContain("update_plan")
  expect(JSON.parse(api.chats[0])).not.toHaveProperty("reasoning")
  expect(JSON.parse(api.chats[1]).reasoning.effort).toBe("medium")
  const menu = await openComposerMenu(page)
  await expect(menu.getByRole("menuitemradio")).toHaveCount(0)
  const code = menu.getByRole("menuitemcheckbox", { name: /编程/ })
  await expect(code).toHaveAttribute("aria-disabled", "true")
  await expect(code).toContainText("当前模型已关闭工具调用。")
  expect(api.chats).toHaveLength(2)
})

test("运行中改变强度只影响下一问，普通回车不排队、不打断", async ({ page }) => {
  const gate = latch()
  const requests: string[] = []
  await page.route(responses, async route => {
    requests.push(route.request().postData()!)
    if (requests.length === 1) await gate.ready
    await route.fulfill(turn("responses", "回复" + requests.length))
  })
  await page.goto(home)
  await ask(page, "普通聊天")
  await expect(button(page, "停止生成")).toBeVisible()
  await effort(page, "中")
  await ask(page, "等待下一问")
  const input = page.locator("[data-chat-input]")
  await expect(input).toHaveValue("等待下一问\n")
  await expect(button(page, "排队作为下一问")).toHaveCount(0)
  gate.release()
  await waitForSavedReply(page, "回复1")
  expect(requests).toHaveLength(1)
  expect(JSON.parse(requests[0]).reasoning.effort).toBe("low")
  await input.press("Enter")
  await waitForSavedReply(page, "回复2")
  expect(JSON.parse(requests[1]).reasoning.effort).toBe("medium")
  expect(requests[1]).toContain("update_plan")
  await effort(page, "轻度")
  await button(page, "重新生成").last().click()
  await waitForSavedReply(page, "回复3")
  expect(JSON.parse(requests[2]).reasoning.effort).toBe("medium")
  expect(requests[2]).toContain("update_plan")
})

test("无模式的旧格式备份只还原正文，不从文字授权工作或编程", async ({ page, api }) => {
  await page.goto(home)
  const dialog = await settings(page, "数据")
  await restoreAll(page, { format: "new-api-chat/1", conversations: [
    { title: "旧工作记录", status: "regular", headId: "old", messages: [{ parentId: null, message: {
      id: "old", role: "user", createdAt: "2026-01-01T00:00:00.000Z", content: [{ type: "text", text: "编程和工作模式" }],
    } }] },
  ] })
  await button(dialog, "关闭").click()
  await page.getByText("旧工作记录", { exact: true }).click()
  await expect(page.getByText("编程和工作模式", { exact: true })).toBeVisible()
  await expect(button(page, "返回聊天")).toHaveCount(0)
  await ask(page, "继续讨论")
  await waitForSavedReply(page, api.reply)
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).not.toMatch(/update_plan|propose_change|run_code/)
})

test("显式保存工作模式的备份保留模式，通用设置可恢复三项单选", async ({ page, api }) => {
  await page.goto(home)
  const dialog = await settings(page, "数据")
  await restoreAll(page, { format: "new-api-chat/1", conversations: [
    { title: "旧会话", status: "regular", custom: { mode: "work" }, messages: [] },
  ] })
  await button(dialog, "关闭").click()
  await page.getByText("旧会话", { exact: true }).click()
  // 旧会话手动保存的工作模式不随强度变化，仍须保留退出入口。
  await expect(button(page, "返回聊天")).toHaveText("工作")
  await effort(page, "高")
  await expect(button(page, "返回聊天")).toHaveCount(0)
  await effort(page, "轻度")
  await expect(button(page, "返回聊天")).toBeVisible()
  await ask(page, "按原模式继续")
  await waitForSavedReply(page, api.reply)
  expect(api.chats[0]).toContain("update_plan")
  await settings(page, "通用")
  await button(dialog, "聊天与工作合并，开启").click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await button(dialog, "关闭").click()
  const menu = await openComposerMenu(page)
  await expect(menu.getByRole("menuitemradio")).toHaveText(["聊天", "工作", "编程"])
  await expect(menu.getByRole("menuitemradio", { name: "工作" })).toBeChecked()
})

test("工作中排入轻度与高强度，按入队时的设置依次发送，运行时不重建", async ({ page }) => {
  const gate = latch()
  const requests: string[] = []
  await page.route(responses, async route => {
    requests.push(route.request().postData()!)
    if (requests.length === 1) await gate.ready
    await route.fulfill(turn("responses", "本次结果" + requests.length))
  })
  await page.goto(home)
  await effort(page, "中")
  await ask(page, "第一问")
  await expect(button(page, "暂停任务")).toBeVisible()
  for (const level of ["轻度", "高"]) {
    await effort(page, level)
    await page.locator("[data-chat-input]").fill("发送" + level)
    await button(page, "排队作为下一问").click()
  }
  await expect(page.locator("[data-slot=message-queue] li")).toHaveCount(2)
  expect(requests).toHaveLength(1)
  gate.release()
  await waitForSavedReply(page, "本次结果3")
  expect(requests.map(raw => JSON.parse(raw).reasoning.effort)).toEqual(["medium", "low", "high"])
  expect(requests.map(raw => raw.includes("update_plan"))).toEqual([true, false, true])
})

test("旧会话显式工作遇到仅中高档模型仍按工作发送，不擅自升级强度", async ({ page, api }) => {
  await page.goto(home)
  const dialog = await settings(page, "数据")
  await restoreAll(page, { format: "new-api-chat/1", conversations: [
    { title: "历史工作", status: "regular", custom: { mode: "work" }, messages: [] },
  ] })
  await selectCategory(page, "模型")
  await button(dialog, "编辑模型 " + site.defaultModel).click()
  for (const name of ["轻度", "极高"]) await dialog.getByRole("checkbox", { name, exact: true }).uncheck()
  await button(dialog, "保存模型").click()
  await button(dialog, "关闭").click()
  await page.getByText("历史工作", { exact: true }).click()
  await expect(button(page, "返回聊天")).toBeVisible()
  await ask(page, "沿用工作")
  await waitForSavedReply(page, api.reply)
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).toContain("update_plan")
  expect(JSON.parse(api.chats[0])).not.toHaveProperty("reasoning.effort")
})
