import { expect, type Page } from "@playwright/test"
import { home, test, waitForSavedReply } from "./mock-api"
import { button, closeFile, panel, pick, writeFile } from "./artifact-fixtures"
import { ask, call, join, latch, messagesOf, plan, responses, setup, shot, spawn, turn } from "./task-fixtures"
import { openComposerMenu } from "./controls"

test.use({ features: { autoOpen: false } })

const side = (page: Page) => page.getByRole("region", { name: "右侧栏" })
for (const stopFirst of [true, false]) {
  test("分工分组、单项停止、只读子对话与消息内进度 " + (stopFirst ? "先停止" : "先完成"), async ({ page }) => {
    const a = latch()
    const b = latch()
    let main = 0
    const children: string[] = []
    await page.route(responses, async route => {
      const input = messagesOf(route.request().postDataJSON())
      if (input[0].content.includes("只读子智能体")) {
        const title = input[1].content
        children.push(title)
        await (title === "核实数字" ? a : b).ready
        return route.fulfill(turn("responses", "核算结果为十"))
      }
      await route.fulfill(turn("responses", main++ ? "任务已汇总" : [
        plan(), spawn("核实数字", "numbers"), spawn("核实资料", "facts"), join,
      ]))
    })
    await page.goto(home)
    await expect(button(page, "右侧栏")).toHaveCount(0)
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "请并行分工核对")
    await expect.poll(() => children.length).toBe(2)
    const region = side(page)
    await expect(region).toHaveCSS("width", "360px")
    await expect(region.getByText("进行中 · 2")).toBeVisible()
    await expect(region.getByText("核对方案费用")).toBeVisible()
    await expect(region.locator("summary").first()).toContainText("核实资料")
    await region.locator("summary").filter({ hasText: "核实数字" }).click()
    await expect(region.getByText("任务指令")).toBeVisible()
    await expect(region.getByRole("textbox")).toHaveCount(0)
    await shot(page, "AX/active-" + stopFirst)
    const stop = button(region, "停止分工“核实资料”")
    if (stopFirst) await stop.click()
    else a.release()
    await expect(region.getByText("进行中 · 1")).toBeVisible()
    await expect(region.getByText("已完成 · 1")).toBeVisible()
    if (stopFirst) a.release()
    else await stop.click()
    b.release()
    await waitForSavedReply(page, "任务已汇总")
    await expect(region.getByText("已完成 · 2")).toBeVisible()
    await expect(region.getByText("已取消")).toBeVisible()
    await expect(region.getByText(/进行中 ·/)).toHaveCount(0)
    await region.locator("summary").filter({ hasText: "核实数字" }).click()
    await expect(region.getByText("核算结果为十")).toBeVisible()
    await shot(page, "AX/done-" + stopFirst)
    await button(region, "关闭右侧栏").click()
    const activity = page.locator("[data-slot=run-activity]")
    await activity.getByRole("button").first().click()
    await expect(activity.locator("[data-slot=job-progress]")).toBeVisible()
    await button(activity, "在右侧栏查看").click()
    await expect(region).toBeVisible()
    await button(region, "关闭右侧栏").focus()
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-panel-toggle]")).toBeFocused()
    await button(page, "新对话").click()
    await expect(button(page, "右侧栏")).toHaveCount(0)
    await page.getByText("请并行分工核对", { exact: true }).first().click()
    await expect(activity).toBeVisible()
    await expect(region).toHaveCount(0)
  })
}

for (const width of [1280, 390]) {
  test("临时聊天中来源、成果和工作区，关闭后草稿保留 " + width, async ({ page }) => {
    let count = 0
    await page.route(responses, route => route.fulfill(count++ ? { json: { output: [
      { type: "message", content: [{ type: "output_text", text: "报告可用",
        annotations: [{ type: "url_citation", url: "https://example.test/abc", title: "渠道说明" }] }] },
    ] } } : turn("responses", [writeFile("报告.md", "create", "# 报告")])))
    await setup(page, width, "dark", "")
    await button(page, "临时聊天").click()
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "核对报告")
    await expect(page.getByText("报告可用")).toBeVisible()
    await page.locator("[data-chat-input]").fill("待发草稿")
    await button(page, "右侧栏").click()
    const region = side(page)
    await expect(region).toHaveCSS("width", width === 390 ? "390px" : "360px")
    await expect(region.getByRole("link", { name: /渠道说明/ })).toHaveAttribute("href", "https://example.test/abc")
    await shot(page, "AX/output-" + width)
    await button(region, "打开 报告.md").click()
    await expect(panel(page)).toBeVisible()
    await expect(region).toHaveCount(0)
    await closeFile(page)
    await expect(region).toBeVisible()
    await button(region, "关闭右侧栏").click()
    await expect(page.locator("[data-chat-input]")).toHaveValue("待发草稿")
  })
}

test("更改来自编程副本，切换会话只显示当前分支", async ({ page }) => {
  let count = 0
  await page.route(responses, route => route.fulfill(turn("responses", count++ ? "核对完毕" :
    [call("propose_change", "rev", { file_id: "F1", base_version: 1, content: "let i = 2\ni++" })])))
  await page.goto(home)
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await pick(page, ["input.js", "let i = 0"])
  await ask(page, "代码检查")
  await waitForSavedReply(page, "核对完毕")
  await button(page, "右侧栏").click()
  await expect(side(page).getByText("1 个文件 · +2 −1")).toBeVisible()
  await button(page, "新对话").click()
  await ask(page, "新一问")
  await expect(side(page)).toBeVisible()
  await expect(side(page).getByText("更改")).toHaveCount(0)
  await page.getByText("代码检查", { exact: true }).first().click()
  await expect(side(page).getByText("1 个文件 · +2 −1")).toBeVisible()
})
