import { expect, type Page } from "@playwright/test"
import { test, waitForSavedReply } from "./mock-api"
import { openComposerMenu, selectCategory } from "./controls"
import { ask, call, completions, join, latch, messagesOf, responses, setup, shot, spawn, turn, useCompletions } from "./task-fixtures"
import { button, download, writeFile } from "./artifact-fixtures"

test.use({ features: { unified: false, autoOpen: false } })

type Language = "zh-CN" | "en"
const office = /\/(?:jszip\.min|word|presentation|workbook|package|generate)-[^/]+\.js/
const feature = /\/(?:engine|workspace|review|preview)-[^/]+\.js/

async function languageMenu(page: Page, language: Language, path: string) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await selectCategory(page, "通用")
  const settings = page.getByRole("dialog")
  await button(settings, "语言，简体中文").click()
  if (language === "en") {
    await page.getByRole("menuitemradio", { name: "English" }).click()
    await expect(settings.getByRole("heading", { name: "General", exact: true })).toBeVisible()
    await button(settings, "Language, English").click()
  }
  await expect(page.getByRole("menuitemradio", { name: language === "en" ? "English" : "简体中文" })).toBeChecked()
  await shot(page, path)
  await page.keyboard.press("Escape")
  await button(settings, language === "en" ? "Close" : "关闭").click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.locator("html")).toHaveAttribute("lang", language)
}

for (const width of [1280, 390]) test.describe("联调矩阵 " + width, () => {
  const phone = width === 390
  test.use({ hasTouch: phone, viewport: { width, height: phone ? 844 : 800 } })

  for (const language of ["zh-CN", "en"] as const) for (const scheme of ["light", "dark"] as const) {
    const protocol = scheme === "light" ? "responses" : "chat"
    const en = language === "en"
    const suffix = "-" + width + "-" + scheme
    const path = (name: string) => "AV/" + language + "/" + name + suffix
    const prompt = en ? "Check the field notes and prepare a short report." : "核对田间记录，整理一份简报。"
    const title = en ? "Compare the readings" : "核对观测数据"
    const one = en ? "Review field notes" : "整理田间记录"
    const two = en ? "Verify rainfall totals" : "复核降雨量"
    const confirm = en ? "Save the weekly summary in this chat?" : "把本周的观测简报保存到当前对话吗？"
    const name = en ? "Rainfall.md" : "降雨简报.md"
    const doc = en ? "# Weekly rainfall\n\nThe two gauges recorded 16 mm and 19 mm.\n\n## Follow-up\n\n- Check the observation times."
      : "# 本周降雨\n\n两个雨量计的读数为 16 毫米和 19 毫米。\n\n## 待核对\n\n- 确认两个站点的观测时段。"
    const done = en ? "I saved the report. The readings differ by 3 mm." : "简报已保存。两个站点的读数相差 3 毫米。"

    test(language + " " + scheme + " 首页、语言、错误重试、分工、确认与成果", async ({ page, api }) => {
      const entry = latch()
      const main: string[] = []
      const workers: string[] = []
      const plan = (end: boolean) => call("update_plan", end ? "checked" : "initial", { steps: [{
        id: "one", title, status: end ? "completed" : "in_progress", resultCallId: end ? "join" : "",
      }] })
      await page.route(protocol === "responses" ? responses : completions, async route => {
        const raw = route.request().postData()!
        const body = JSON.parse(raw)
        const input = messagesOf(body)
        if (input[0].content.includes("只读子智能体")) {
          workers.push(raw)
          await entry.ready
          return route.fulfill(turn(protocol, input[1].content === one ? "16 mm" : "19 mm"))
        }
        main.push(raw)
        if (main.length === 1) return route.fulfill({ status: 429, json: { error: { message: "channel limit sk-not-for-display" } } })
        return route.fulfill(turn(protocol, [
          [plan(false), spawn(one, "first"), spawn(two, "second"), join],
          [plan(true), call("request_user_input", "allow", { question: confirm, scope: "write_file" })],
          [writeFile(name, "draft", doc)], done,
        ][main.length - 2]))
      })
      await setup(page, width, scheme, "")
      if (protocol === "chat") await useCompletions(page)
      await languageMenu(page, language, path("language"))
      await expect(page.getByText(en ? "Where should we begin?" : "我们从哪里开始？", { exact: true })).toBeVisible()
      await expect(page.locator("[data-slot=run-activity], [data-slot=artifact-card]")).toHaveCount(0)
      await shot(page, path("home"))
      expect(api.requests.filter(p => /\/en-(?!more-).*\.js/.test(p))).toHaveLength(en ? 1 : 0)
      expect(api.requests.filter(p => feature.test(p) || office.test(p))).toEqual([])
      expect(main).toHaveLength(0)
      await button(page, en ? "Add files or change chat settings" : "添加附件或设置对话").click()
      await page.getByRole("menuitemradio", { name: en ? "Work" : "工作", exact: true }).click()
      await expect(button(page, en ? "Return to chat" : "返回聊天")).toBeVisible()
      await ask(page, prompt)
      await expect(page.getByText(/HTTP 429.*channel limit/)).toBeVisible()
      await expect(page.getByText(/sk-not-for-display/)).toHaveCount(0)
      const retry = button(page, en ? "Retry" : "重试")
      await expect(retry).toBeVisible()
      await shot(page, path("retry"))
      await retry.click()
      await expect.poll(() => workers.length).toBe(2)
      expect(main).toHaveLength(2)
      const activity = page.locator("[data-slot=run-activity]")
      await activity.getByRole("button", { name: new RegExp(title) }).click()
      const children = activity.locator("[data-slot=task-card]")
      await expect(children).toHaveCount(2)
      await expect(activity.getByRole("progressbar")).toHaveAttribute("aria-valuetext", en ? "0/1 step" : "0/1 步")
      await expect(children.first()).toContainText(en ? "In progress" : "执行中")
      await expect(button(activity, en ? "Pause task" : "暂停任务")).toBeVisible()
      await shot(page, path("running"))
      entry.release()
      const card = page.locator("[data-slot=approval-card]")
      await expect(card).toContainText(confirm)
      await activity.getByRole("button", { name: en ? /Waiting for your reply/ : /等待你答复/ }).click()
      await expect(children.filter({ visible: true })).toHaveCount(0)
      const approve = button(card, en ? "Confirm and continue" : "确认并继续")
      await expect(approve).toBeVisible()
      await expect(button(card, en ? "Decline" : "拒绝")).toBeVisible()
      await shot(page, path("approval"))
      if (phone) await approve.tap()
      else await approve.press("Enter")
      await waitForSavedReply(page, done)
      expect(main).toHaveLength(5)
      expect(main[3]).toContain("已确认。")
      for (const raw of [...main, ...workers]) {
        expect(JSON.parse(raw).store).toBe(false)
        expect(raw).not.toMatch(/sk-not-for-display|sk-browser-test/)
      }
      expect(main[0]).toContain("处理用户委派的工作")
      expect(main[0]).toContain("创建或更新完整计划")
      expect(api.requests.filter(p => /\/workspace-/.test(p) || office.test(p))).toEqual([])
      const input = page.locator("[data-chat-input]")
      const draft = en ? "Keep this draft" : "保留这段草稿"
      await input.fill(draft)
      await button(page, (en ? "Open " : "打开 ") + name).first().click()
      const region = page.getByRole("region", { name: en ? "File workspace" : "成果工作区" })
      const field = region.getByRole("textbox", { name: en ? "Draft" : "编辑稿", exact: true })
      await expect(field).toHaveValue(doc)
      const box = await region.boundingBox()
      expect(box?.width).toBe(phone ? width : 576)
      if (phone) expect(box?.height).toBe(844)
      expect(api.requests.filter(path => /\/workspace-/.test(path))).toHaveLength(1)
      await shot(page, path("workspace"))
      await button(region, en ? "Export as…" : "导出为…").click()
      const file = button(region, en ? "Download DOCX file" : "下载 DOCX 文件")
      await expect(file).toBeVisible()
      expect(api.requests.filter(p => office.test(p))).toEqual([])
      await shot(page, path("document"))
      const data = await download(page, file, name.replace(".md", ".docx"))
      expect(data.subarray(0, 2).toString()).toBe("PK")
      expect(api.requests.filter(p => /\/jszip\.min-/.test(p))).toHaveLength(1)
      await button(region, en ? "Close workspace" : "关闭工作区").click()
      await expect(input).toHaveValue(draft)
      expect(main).toHaveLength(5)
      expect(api.chats).toEqual([])
    })
  }
})
