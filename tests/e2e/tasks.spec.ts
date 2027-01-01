import { expect } from "@playwright/test"
import { openComposerMenu, selectCategory } from "./controls"
import { test, waitForSavedReply } from "./mock-api"
import { ask, calculate, plan, responses, selectMode, setup, shot, turn } from "./task-fixtures"

test.use({ features: { unified: false } })

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  test("工作模式完成计划并保留会话选择 " + width + color, async ({ page, api }) => {
    const requests: string[] = []
    await page.route(responses, route => {
      requests.push(route.request().postData()!)
      const result = [[plan()], [calculate], [plan(true)], "核对完毕，费用总计 25 元。"][requests.length - 1]
      return route.fulfill(turn(result))
    })
    await setup(page, width, color)
    expect(api.requests.some(r => /\/engine-/.test(r))).toBe(false)
    const menu = await openComposerMenu(page)
    await expect(menu.getByRole("menuitemradio", { name: "工作", exact: true })).toBeChecked()
    await shot(page, "AO/menu-" + width + "-" + color)
    await page.keyboard.press("Escape")
    await ask(page, "请核对 10 元和 15 元的费用")
    await expect(page.getByText("核对完毕，费用总计 25 元。")).toBeVisible()
    await waitForSavedReply(page, "核对完毕，费用总计 25 元。")
    expect(requests).toHaveLength(4)
    expect(requests[0]).toContain("update_plan")
    const activity = page.locator("[data-slot=run-activity]")
    await activity.getByRole("button", { name: /^思考过程/ }).click()
    await expect(activity.getByText("核对方案费用")).toBeVisible()
    await expect(activity.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1")
    await shot(page, "AO/plan-" + width + "-" + color)
    if (width === 1280 && color === "light") {
      await page.reload()
      await page.getByText("请核对 10 元和 15 元的费用", { exact: true }).first().click()
      await expect(page.getByRole("button", { name: "返回聊天" })).toBeVisible()
      await page.getByRole("button", { name: "返回聊天" }).click()
      await page.unroute(responses)
      await ask(page, "普通问题")
      await expect(page.getByText(api.reply)).toBeVisible()
      expect(api.chats).toHaveLength(1)
      expect(api.chats[0]).not.toContain("update_plan")
    }
  })
}


test("答案完整但最后一步没更新时按完成显示，接口报错时仍提示没做完", async ({ page }) => {
  let step = 0
  await page.route(responses, route => {
    const result = [[plan()], "核对完毕，费用总计 25 元。", [plan()]][step++]
    return route.fulfill(result ? turn(result) : { status: 500, json: { error: { message: "上游出错" } } })
  })
  await setup(page)
  await ask(page, "核对费用")
  await waitForSavedReply(page, "核对完毕，费用总计 25 元。")
  const unfinished = page.getByText(/未完成|失败|没有做完/)
  const activity = page.locator("[data-slot=run-activity]")
  await expect(activity.getByRole("button", { name: /^思考过程/ })).toBeVisible()
  await expect(unfinished).toHaveCount(0)
  await activity.getByRole("button", { name: /^思考过程/ }).click()
  await expect(activity.getByText("核对方案费用")).toBeVisible()
  await expect(activity.getByText(/已中断|已完成/)).toHaveCount(0)
  await page.getByRole("button", { name: "任务提醒" }).click()
  await expect(unfinished).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.reload()
  await page.getByRole("button", { name: "核对费用", exact: true }).click()
  await expect(page.getByText("核对完毕，费用总计 25 元。")).toBeVisible()
  await expect(unfinished).toHaveCount(0)

  await page.getByRole("button", { name: "新对话" }).click()
  await selectMode(page)
  await ask(page, "再核对一次")
  await expect(page.getByText(/HTTP 500/).first()).toBeVisible()
  await expect(unfinished.first()).toBeVisible()
})

test("新会话回归聊天，关闭工作模式后旧任务可读，继续发送只走原通道", async ({ page, api }) => {
  await setup(page)
  await ask(page, "这是一条工作记录")
  await waitForSavedReply(page, api.reply)
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).toContain("update_plan")
  await page.getByRole("button", { name: "新对话" }).click()
  await expect(page.getByRole("button", { name: "返回聊天" })).toHaveCount(0)
  await page.getByText("这是一条工作记录", { exact: true }).first().click()
  await expect(page.getByRole("button", { name: "返回聊天" })).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const dialog = await selectCategory(page, "通用")
  await dialog.getByRole("button", { name: "工作模式，开启" }).click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(page.getByRole("button", { name: "返回聊天" })).toHaveCount(0)
  await expect(page.getByText(api.reply)).toBeVisible()
  const menu = await openComposerMenu(page)
  await expect(menu.getByRole("menuitem", { name: "工作", exact: true })).toHaveCount(0)
  await expect(menu.getByRole("menuitemcheckbox", { name: "工作", exact: true })).toHaveCount(0)
  await expect(menu.getByRole("menuitemradio", { name: "工作", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await ask(page, "继续普通问答")
  await expect(page.getByText(api.reply)).toHaveCount(2)
  expect(api.chats).toHaveLength(2)
  expect(api.chats[1]).not.toContain("update_plan")
})


for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  test("分工额度说明和独立开关 " + width + color, async ({ page, api }) => {
    await setup(page, width, color)
    await expect(page.getByText("分工会额外消耗额度", { exact: true })).toBeVisible()
    await shot(page, "AP/mode-" + width + "-" + color)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const dialog = await selectCategory(page, "通用")
    await expect(dialog.getByText(/单独调用模型/)).toBeVisible()
    await shot(page, "AP/settings-" + width + "-" + color)
    await dialog.getByRole("button", { name: "子智能体，开启" }).click()
    await page.getByRole("menuitemradio", { name: "停用" }).click()
    await dialog.getByRole("button", { name: "关闭", exact: true }).click()
    await ask(page, "只交给主任务")
    await expect(page.getByText(api.reply)).toBeVisible()
    expect(api.chats).toHaveLength(1)
    expect(api.chats[0]).toContain("update_plan")
    expect(api.chats[0]).not.toContain("spawn_agent")
  })
}


test("工作模式菜单明确呈现勾选状态，键盘可切回普通聊天", async ({ page }) => {
  await setup(page)
  const menu = await openComposerMenu(page)
  const work = menu.getByRole("menuitemradio", { name: "工作", exact: true })
  const chat = menu.getByRole("menuitemradio", { name: "聊天", exact: true })
  await expect(work).toBeChecked()
  await expect(chat).not.toBeChecked()
  await chat.press("Enter")
  await expect(page.getByRole("button", { name: "返回聊天" })).toHaveCount(0)
  await openComposerMenu(page)
  await expect(work).not.toBeChecked()
  await expect(chat).toBeChecked()
})
