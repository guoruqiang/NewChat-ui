import { mkdir, writeFile as writeBytes } from "node:fs/promises"
import { expect } from "@playwright/test"
import JSZip from "jszip"
import { test, waitForSavedReply } from "./mock-api"
import { ask, call, completions, join, latch, messagesOf, responses, setup, shot, spawn, turn, useCompletions } from "./task-fixtures"
import { action, button, closeFile, download, edit, history, openFile, panel, pick, writeFile } from "./artifact-fixtures"

test.use({ features: { unified: false, autoOpen: false } })

const prompt = "比较三种灌溉方案，生成一页报告和对比表"
const addition = "只采用附件，不再联网"
const a = "田间调研：滴灌每亩 120 元，微喷每亩 150 元，沟灌每亩 90 元。滴灌节水 30%，微喷节水 20%。"
const b = "供应商报价：滴灌 125 元/亩，微喷 150 元/亩，沟灌 90 元/亩。三项均缺少运费，沟灌缺少节水率。"
const report = [
  "# 三种灌溉方案对比",
  "建议优先采用滴灌。按田间调研与报价，滴灌节水率最高。",
  "## 费用与节水率",
  "| 方案 | 元/亩 | 节水率 |",
  "| --- | ---: | ---: |",
  "| 滴灌 | 120 或 125 | 30% |",
  "| 微喷 | 150 | 20% |",
  "| 沟灌 | 90 | 待补 |",
  "## 待核对",
  "- 滴灌成本有冲突，调研为 120 元，报价为 125 元。",
  "- 三种方案都缺运费，沟灌还缺节水率。",
  "来源：田间调研.txt、供应商报价.txt",
].join("\n")
const edited = report.replace("建议优先采用滴灌。", "先核实滴灌单价与运费，再决定是否试点。")
const table = "方案,调研单价,报价,节水率,运费\n滴灌,120,125,30%,\n微喷,150,150,20%,\n沟灌,90,90,,"
const done = "只使用两份附件。滴灌单价有 120 元与 125 元的冲突，三项都缺运费，沟灌缺节水率。报告和对比表已保存。"
const steps = ["整理材料和核对数字", "生成一页报告", "生成对比表"]
const plan = (completed: number) => call("update_plan", "plan-" + completed, {
  steps: steps.map((title, i) => ({
    id: "s" + i, title, status: i < completed ? "completed" : i === completed ? "in_progress" : "pending",
    resultCallId: i < completed ? ["join", "report", "table"][i] : "",
  })),
})

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  const protocol = color === "light" ? "responses" : "chat"
  const suffix = "-" + width + "-" + color
  test("工作示例 · 附件分工、中途限制、修改下载和刷新 " + protocol + width, async ({ page }) => {
    const main: string[] = []
    const agents: string[] = []
    const resumed: string[] = []
    const hold = latch()
    const replies = [
      [plan(0), spawn("整理田间材料", "a", ["F1"]), spawn("核对两份资料的数字", "b", ["F1", "F2"]), join],
      [plan(1), writeFile("灌溉报告.md", "report", report)],
      [plan(2), writeFile("方案对比.csv", "table", table)],
      [plan(3)], done,
    ]
    await page.route(protocol === "responses" ? responses : completions, async route => {
      const raw = route.request().postData()!
      const body = JSON.parse(raw)
      const input = messagesOf(body)
      if (input[0].content.includes("只读子智能体")) {
        if (!raw.includes(addition)) {
          agents.push(raw)
          await hold.ready
          return route.fulfill(turn(protocol, "已提取必要信息。"))
        }
        resumed.push(raw)
        return route.fulfill(turn(protocol, input[1].content === "整理田间材料"
          ? "田间调研记录三种方案，沟灌未列节水率。" : "滴灌 120 与 125 元冲突，微喷 150、沟灌 90 一致。缺少运费。"))
      }
      main.push(raw)
      return route.fulfill(turn(protocol, replies[main.length - 1]))
    })
    await setup(page, width, color)
    if (protocol === "chat") await useCompletions(page)
    await pick(page, ["田间调研.txt", a], ["供应商报价.txt", b])
    await expect(page.getByText("供应商报价.txt").first()).toBeVisible()
    await ask(page, prompt)
    await expect.poll(() => agents.length).toBe(2)
    expect(main).toHaveLength(1)
    const sort = agents.find(s => s.includes("整理田间材料"))!
    expect(sort).toContain(a)
    expect(sort).not.toContain(b)
    expect(agents.find(s => s.includes("核对两份资料的数字"))).toContain(b)
    await page.locator("[data-slot=run-activity]").getByRole("button", { name: /整理材料和核对数字/ }).click()
    await expect(page.locator("[data-slot=task-card]")).toHaveCount(2)
    await page.locator("[data-chat-input]").fill(addition)
    await button(page, "补充当前任务").click()
    await expect(page.getByText("你已补充 · " + addition, { exact: true })).toBeVisible()
    await shot(page, "work/delegation" + suffix)
    hold.release()
    await waitForSavedReply(page, done)
    expect(main).toHaveLength(5)
    expect(resumed).toHaveLength(2)
    for (const raw of [...resumed, ...main.slice(1)]) {
      expect(raw).toContain(addition)
      const tools = JSON.parse(raw).tools as { name?: string; type: string; function?: { name: string } }[]
      expect(tools.map(t => t.function?.name ?? t.name ?? t.type)).not.toContain("web_run")
      expect(tools.map(t => t.type)).not.toContain("web_search")
      expect(JSON.parse(raw).store).toBe(false)
    }
    expect(main[1]).toContain("滴灌 120 与 125 元冲突")
    expect(main[1]).toContain("沟灌未列节水率")
    await page.locator("[data-slot=run-activity]").getByRole("button", { name: /已完成 · 3\/3 步/ }).click()
    await expect(page.getByText(done)).toBeVisible()
    await expect(page.locator("[data-role=assistant] [data-slot=artifact-card]")).toHaveCount(2)
    const side = page.getByRole("region", { name: "右侧栏" })
    await expect(side.locator("[data-slot=artifact-card]")).toHaveCount(width === 1280 ? 2 : 0)
    await shot(page, "work/result" + suffix)
    if (width === 1280) await button(page, "关闭右侧栏").click()
    await openFile(page, "灌溉报告.md")
    await expect(edit(page)).toHaveValue(report)
    await edit(page).fill(edited)
    await action(page, "保存修改").click()
    await expect(history(page)).toHaveValue("2")
    await action(page, "导出为…").click()
    await expect(panel(page).getByText(/先核实滴灌单价与运费/)).toBeVisible()
    await shot(page, "work/report" + suffix)
    const doc = await download(page, action(page, "下载 DOCX 文件"), "灌溉报告.docx")
    const docXml = await (await JSZip.loadAsync(doc)).file("word/document.xml")!.async("string")
    expect(docXml).toContain("先核实滴灌单价与运费")
    expect(docXml).toContain("三种方案都缺运费")
    expect(docXml).not.toContain('w:type="page"')
    await closeFile(page)
    await openFile(page, "方案对比.csv")
    await expect(edit(page)).toHaveValue(table)
    await action(page, "导出为…").click()
    await expect(panel(page).getByRole("row")).toHaveCount(4)
    await shot(page, "work/table" + suffix)
    const xlsx = await download(page, action(page, "下载 XLSX 文件"), "方案对比.xlsx")
    const sheet = await (await JSZip.loadAsync(xlsx)).file("xl/worksheets/sheet1.xml")!.async("string")
    expect(sheet).toContain("<v>120</v>")
    expect(sheet).toContain("<v>125</v>")
    if (width === 1280 && color === "light") {
      await mkdir("test-results/work/files", { recursive: true })
      await writeBytes("test-results/work/files/灌溉报告.docx", doc)
      await writeBytes("test-results/work/files/方案对比.xlsx", xlsx)
    }
    await page.reload()
    if (width === 390) await button(page, "打开对话列表").click()
    await button(page.getByRole("navigation", { name: "对话列表" }), prompt).click()
    await openFile(page, "灌溉报告.md")
    await expect(history(page)).toHaveValue("2")
    await expect(edit(page)).toHaveValue(edited)
    await shot(page, "work/restored" + suffix)
    expect(main).toHaveLength(5)
  })
}
