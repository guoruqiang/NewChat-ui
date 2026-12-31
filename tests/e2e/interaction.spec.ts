import { expect, type Page } from "@playwright/test"
import { openComposerMenu, selectCategory } from "./controls"
import { test, waitForSavedReply } from "./mock-api"
import {
  ask, call, completions, join, latch, plan, question, responses, setup, shot, spawn, turn, useCompletions, messagesOf,
} from "./task-fixtures"

test.use({ features: { unified: false } })

const summary = "两份资料有冲突，缺少运费。"
const addition = "只采用附件，不再联网"
const work = "比较两份资料"
const start = [plan(), spawn("整理材料", "sort"), spawn("核实数字", "check"), join]
const done = call("update_plan", "updated", { steps: [
  { id: "s1", title: "按附件核对方案费用", status: "completed", resultCallId: "join" },
] })

async function queue(page: Page, text: string) {
  await page.locator("[data-chat-input]").fill(text)
  await page.getByRole("button", { name: "排队作为下一问" }).click()
  await expect(page.locator("[data-chat-input]")).toHaveValue("")
}

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  const protocol = color === "dark" ? "chat" : "responses"
  test("规划、并行分工、补充要求、拒绝联网、修订与汇总 " + protocol + width, async ({ page }) => {
    const hold = latch()
    const calls: string[] = []
    const children: string[] = []
    const continued: string[] = []
    await page.route(protocol === "responses" ? responses : completions, async route => {
      const raw = route.request().postData()!
      const req = JSON.parse(raw)
      const input = messagesOf(req)
      if (input[0].content.includes("只读子智能体")) {
        const name = input[1].content
        if (!raw.includes(addition)) {
          children.push(name)
          await hold.ready
          return route.fulfill(turn(protocol, "收到资料"))
        }
        continued.push(raw)
        return route.fulfill(turn(protocol, name + " · 附件核对完成"))
      }
      calls.push(raw)
      return route.fulfill(turn(protocol, [start, [question], [done], summary][calls.length - 1]))
    })
    await setup(page, width, color)
    if (protocol === "chat") await useCompletions(page)
    await ask(page, work)
    await expect.poll(() => children.length).toBe(2)
    const activity = page.locator("[data-slot=run-activity]")
    await activity.getByRole("button", { name: /核对方案费用/ }).click()
    const tasks = page.locator("[data-slot=task-card]")
    await expect(tasks).toHaveCount(2)
    await tasks.first().getByRole("button", { name: /^整理材料 执行中$/ }).click()
    await expect(page.getByText("任务指令", { exact: true })).toBeVisible()
    await shot(page, "AQ/running-" + width + "-" + color)
    await page.locator("[data-chat-input]").fill(addition)
    await page.getByRole("button", { name: "补充当前任务" }).click()
    await expect(page.locator("[data-chat-input]")).toHaveValue("")
    await expect(activity.getByText("你已补充 · " + addition, { exact: true })).toBeVisible()
    await expect(tasks.first().getByText(addition, { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "暂停任务" }).click()
    await expect(activity.getByText(/仍有 2 个请求在途/)).toBeVisible()
    hold.release()
    await expect(activity.getByText(/仍有 2 个请求在途/)).toHaveCount(0)
    expect(calls).toHaveLength(1)
    expect(continued).toHaveLength(0)
    await page.getByRole("button", { name: "继续任务" }).click()
    await expect(page.getByText("允许联网核实价格吗？", { exact: true })).toBeVisible()
    await expect(tasks.first().getByText("整理材料 · 附件核对完成")).toBeVisible()
    await activity.getByRole("button", { name: /等待你答复/ }).click()
    await shot(page, "AQ/approval-" + width + "-" + color)
    const reject = page.getByRole("button", { name: "拒绝", exact: true })
    if (width === 1280) await reject.press("Enter")
    else await reject.click()
    await expect(page.getByText(summary)).toBeVisible()
    await waitForSavedReply(page, summary)
    expect(calls).toHaveLength(4)
    expect(continued).toHaveLength(2)
    for (const raw of [...calls.slice(1), ...continued]) {
      expect(raw).toContain(addition)
      const tools = JSON.parse(raw).tools as { name?: string; type: string; function?: { name: string } }[]
      expect(tools.map(t => t.function?.name ?? t.name ?? t.type)).not.toContain("web_run")
      expect(tools.map(t => t.type)).not.toContain("web_search")
      expect(JSON.parse(raw).store).toBe(false)
    }
    expect(calls[2]).toContain("用户已拒绝")
    await expect(activity.getByRole("button", { name: /已完成 · 1\/1 步/ })).toBeVisible()
  })
}

test("排队提前移除，队列派发中再排队不打断；取消后不启动剩余请求", async ({ page }) => {
  const hold = latch()
  const second = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    const input = route.request().postDataJSON().input
    const text = input.at(-1).content
    prompts.push(text)
    if (text === "开始") await hold.ready
    if (text === "下一个") await second.ready
    await route.fulfill(turn("responses", text + "结果"))
  })
  await setup(page)
  await ask(page, "开始")
  await expect(page.getByRole("button", { name: "暂停任务" })).toBeVisible()
  await queue(page, "待取消")
  await queue(page, "移除这项")
  await queue(page, "下一个")
  await page.getByRole("button", { name: "移除“移除这项”" }).click()
  await page.getByRole("button", { name: "提前“下一个”" }).click()
  await expect(page.locator("[data-slot=message-queue] li").first()).toContainText("下一个")
  expect(prompts).toEqual(["开始"])
  hold.release()
  await expect.poll(() => prompts).toEqual(["开始", "下一个"])
  await queue(page, "排队期间的新问题")
  await page.getByRole("button", { name: "全部停止" }).press("Enter")
  await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible()
  second.release()
  await expect(page.locator("[data-slot=message-queue]")).toHaveCount(0)
  await ask(page, "新任务")
  await expect(page.getByText("新任务结果")).toBeVisible()
  expect(prompts).toEqual(["开始", "下一个", "新任务"])
})


for (const width of [1280, 390]) {
  test("确认、单独停止和键盘返回 " + width, async ({ page }) => {
    const waiting = latch()
    let count = 0
    const parent: string[] = []
    await page.route(responses, async route => {
      const input = messagesOf(route.request().postDataJSON())
      if (input[0].content.includes("只读子智能体")) {
        count++
        if (input[1].content === "停止这项") await waiting.ready
        return route.fulfill(turn("responses", "独立分析完成"))
      }
      parent.push(route.request().postData()!)
      return route.fulfill(turn("responses", [
        [spawn("停止这项", "stop"), spawn("保留这项", "keep"), join],
        [question], "已取得确认",
      ][parent.length - 1]))
    })
    await setup(page, width)
    await ask(page, "独立分析")
    await expect.poll(() => count).toBe(2)
    await page.locator("[data-slot=run-activity]").getByRole("button", { name: /^执行中/ }).click()
    const stop = page.getByRole("button", { name: "停止“停止这项”" })
    if (width === 1280) await stop.press("Enter")
    else await stop.click()
    await expect(page.getByRole("button", { name: /^停止这项 已取消/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /^保留这项 已完成/ })).toBeVisible()
    waiting.release()
    const approve = page.getByRole("button", { name: "确认并继续" })
    if (width === 1280) await approve.press("Enter")
    else await approve.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
    await expect(page.getByText("已取得确认")).toBeVisible()
    await expect(page.locator("[data-chat-input]")).toBeFocused()
    expect(parent).toHaveLength(3)
    expect(parent[1]).toContain("cancelled")
    expect(parent[1]).toContain("独立分析完成")
    expect(parent[2]).toContain("已确认")
  })
}

test("连续点击重试只启动一个新任务，上游说明可见", async ({ page }) => {
  let count = 0
  await page.route(responses, route => {
    if (!count++) return route.fulfill({ status: 429, json: { error: { message: "限流原因 sk-hidden" } } })
    return route.fulfill(turn("responses", "单次重试结果"))
  })
  await setup(page)
  await ask(page, "触发限流")
  await expect(page.getByText(/HTTP 429.*限流原因/)).toBeVisible()
  await expect(page.getByText(/sk-hidden/)).toHaveCount(0)
  await page.getByRole("button", { name: "重试", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(page.getByText("单次重试结果")).toBeVisible()
  await waitForSavedReply(page, "单次重试结果")
  expect(count).toBe(2)
})

test("切换会话不串入等待决定、队列或旧任务结果", async ({ page }) => {
  let count = 0
  await page.route(responses, route => {
    const req = route.request().postDataJSON()
    const ordinary = req.input.at(-1).content === "另一个问题"
    return route.fulfill(turn("responses", ordinary ? "普通答复" : count++ ? "旧会话答复" : [question]))
  })
  await setup(page)
  await ask(page, "原会话问题")
  await expect(page.getByRole("button", { name: "确认并继续" })).toBeVisible()
  await page.getByRole("button", { name: "新对话" }).click()
  await expect(page.getByRole("button", { name: "确认并继续" })).toHaveCount(0)
  await ask(page, "另一个问题")
  await expect(page.getByText("普通答复")).toBeVisible()
  await expect(page.locator("[data-slot=run-activity]")).toHaveCount(0)
  await page.getByText("原会话问题", { exact: true }).first().click()
  await page.getByRole("button", { name: "拒绝", exact: true }).click()
  await expect(page.getByText("旧会话答复")).toBeVisible()
  await expect(page.getByText("普通答复")).toHaveCount(0)
  expect(count).toBe(2)
})


test("任务等待时更改语言保留答复和草稿，界面用英文，工具与拒绝原因保持原文", async ({ page }) => {
  const requests: string[] = []
  await page.route(responses, route => {
    requests.push(route.request().postData()!)
    return route.fulfill(turn("responses", requests.length === 1 ? [question] : "只采用附件。"))
  })
  await setup(page)
  await ask(page, "请先确认")
  const input = page.locator("[data-chat-input]")
  await page.getByLabel("你的答复").fill("材料已足够")
  await input.fill("下一问草稿")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  await settings.getByRole("button", { name: "语言，简体中文" }).click()
  await page.getByRole("menuitemradio", { name: "English" }).click()
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await expect(page.getByLabel("Your answer")).toHaveValue("材料已足够")
  await expect(input).toHaveValue("下一问草稿")
  expect(requests).toHaveLength(1)
  await page.getByRole("button", { name: "Decline", exact: true }).click()
  await expect(page.getByText("只采用附件。")).toBeVisible()
  expect(requests).toHaveLength(2)
  const before = JSON.parse(requests[0])
  const after = JSON.parse(requests[1])
  expect(after.instructions).toBe(before.instructions)
  expect(before.instructions).toContain("处理用户委派的工作")
  expect(after.tools.find((t: { name: string }) => t.name === "update_plan"))
    .toEqual(before.tools.find((t: { name: string }) => t.name === "update_plan"))
  expect(requests[1]).toContain("用户已拒绝，禁止执行该操作。材料已足够")
})

test("补充明确限定后显示当前限定，撤销后恢复联网声明；相反说法不加限定", async ({ page }) => {
  const hold = latch()
  const bodies: string[] = []
  const step = call("calculate", "step", { operation: "add", a: 1, b: 2 })
  await page.route(responses, async route => {
    bodies.push(route.request().postData()!)
    if (bodies.length === 1) {
      await hold.ready
      return route.fulfill(turn("responses", [step]))
    }
    if (bodies.length === 2) return route.fulfill(turn("responses", [call("calculate", "next", { operation: "add", a: 2, b: 2 })]))
    return route.fulfill(turn("responses", "已按最新要求完成"))
  })
  await setup(page)
  await ask(page, work)
  await expect.poll(() => bodies.length).toBe(1)
  const input = page.locator("[data-chat-input]")
  await input.fill("不仅附件，还要联网查最新数据")
  await page.getByRole("button", { name: "补充当前任务" }).click()
  const limits = page.locator("[data-slot=task-limits]")
  await expect(limits).toHaveCount(0)
  await input.fill(addition)
  await page.getByRole("button", { name: "补充当前任务" }).click()
  await expect(limits).toContainText("已按你的补充限定：只用本次附件，不再联网。")
  await shot(page, "review/limits-1280-light")
  await limits.getByRole("button", { name: "撤销限定" }).click()
  await expect(limits).toHaveCount(0)
  await page.locator("[data-slot=run-activity]").getByRole("button").first().click()
  await expect(page.getByText("已撤销限定", { exact: true })).toBeVisible()
  hold.release()
  await expect(page.getByText("已按最新要求完成")).toBeVisible()
  const tools = (raw: string) => JSON.stringify(JSON.parse(raw).tools ?? [])
  expect(tools(bodies[1])).toContain("web_run")
  expect(bodies[1]).toContain("用户撤销了按补充内容识别的限定")
})
