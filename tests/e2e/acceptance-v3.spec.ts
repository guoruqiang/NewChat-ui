import { expect, type Page } from "@playwright/test"
import base from "../../src/i18n/en"
import moreEnglish from "../../src/i18n/en-more"
import type { Phrase } from "../../src/i18n/zh-CN"
import { button, directory, download, proposed, selectAnswer, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { site, storage, test, waitForSavedReply } from "./mock-api"
import { ask, calculate, call, join, latch, messagesOf, plan, question, responses, setup, shot, spawn, turn } from "./task-fixtures"

const en = { ...base, ...moreEnglish }

test.describe.configure({ mode: "parallel" })

for (const language of ["zh-CN", "en"]) for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  const t = (key: Phrase) => language === "en" ? en[key] : key
  const variant = [language, width, color].join("-")
  const mobile = width === 390
  const capture = (page: Page, name: string) => shot(page, "BF/matrix/" + name + "-" + variant)

  async function settings(page: Page, tab: Parameters<typeof selectCategory>[1]) {
    await (await openComposerMenu(page, t)).getByRole("menuitem", { name: t("对话设置") }).click()
    return selectCategory(page, tab, t)
  }

  async function start(page: Page, ultra = false) {
    if (language === "en") await page.addInitScript(() => {
      if (window === top) localStorage.setItem("new-api-chat:language", "en")
    })
    await setup(page, width, color, "")
    if (ultra) {
      const dialog = await settings(page, "模型")
      await button(dialog, t("编辑模型 {id}").replace("{id}", site.defaultModel)).click()
      await dialog.getByRole("checkbox", { name: "Ultra" }).check()
      await button(dialog, t("保存模型")).click()
      await button(dialog, t("关闭")).click()
    }
    await expect(page.locator("html")).toHaveAttribute("lang", language)
    await expect(page.getByRole("heading", { name: t("我们从哪里开始？") })).toBeVisible()
  }

  async function more(page: Page, title: string, item: Phrase) {
    if (mobile) await button(page, t("打开对话列表")).click()
    const row = page.locator('[data-slot="aui_thread-list-item"]:visible').filter({ hasText: title })
    await row.hover()
    await button(row, t("更多操作")).click()
    await page.getByRole("menuitem", { name: t(item), exact: true }).click()
  }

  test.describe(variant, () => {
    test("合并模式、实跑两路分工、进度与提醒", async ({ page }) => {
      await start(page, true)
      const medium = latch()
      const workers = latch()
      const children: string[] = []
      const main: string[] = []
      await page.route(responses, async route => {
        const raw = route.request().postData()!
        const items = messagesOf(JSON.parse(raw))
        if (items[0].content.includes("只读子智能体")) {
          children.push(items[1].content)
          await workers.ready
          return route.fulfill(turn(items[1].content + " 42"))
        }
        main.push(raw)
        if (main.length === 2) await medium.ready
        return route.fulfill(turn([
          [plan(), calculate], [plan(true)], "25 元",
          [spawn("成本", "cost"), spawn("产量", "yield"), join], "核对完毕", [question], "已确认",
        ][main.length - 1]))
      })
      const picker = page.getByRole("combobox")
      await expect(picker).toHaveAccessibleName(new RegExp(t("轻度")))
      await capture(page, "01-home")
      await picker.click()
      await expect(page.getByRole("radio")).toHaveText([t("轻度"), t("中"), t("高"), t("极高"), "Ultra"])
      await capture(page, "02-effort")
      await page.getByRole("radio", { name: t("中"), exact: true }).click()
      await page.keyboard.press("Escape")
      await expect(page.locator("[data-model-picker]").getByRole("combobox")).toHaveAccessibleName(new RegExp(t("中") + "$"))
      await expect(button(page, t("返回聊天"))).toHaveCount(0)
      await ask(page, "核对方案费用")
      await expect.poll(() => main.length).toBe(2)
      await expect(page.locator("[data-slot=run-activity]")).toContainText("核对方案费用")
      expect(main[0]).toContain("update_plan")
      await capture(page, "03-medium")
      medium.release()
      await waitForSavedReply(page, "25 元")
      await picker.click()
      await page.getByRole("radio", { name: "Ultra" }).click()
      await page.keyboard.press("Escape")
      await ask(page, "复核试验数据")
      await expect.poll(() => [...children].sort()).toEqual(["产量", "成本"])
      expect(main[3]).toContain("可以在有利时主动分派")
      expect(main[3]).toContain('"ultra"')
      const region = page.getByRole("region", { name: t("右侧栏") })
      if (!mobile) await button(region, t("关闭右侧栏")).click()
      const activity = page.locator("[data-slot=run-activity]").last()
      await activity.getByRole("button").first().click()
      await expect(activity).toContainText("产量")
      await expect(activity).toContainText("成本")
      if (mobile) {
        const pause = button(page, t("暂停任务"))
        await pause.scrollIntoViewIfNeeded()
        await expect(pause).toBeInViewport()
        await expect(button(page, t("停止生成"))).toBeInViewport()
      }
      await capture(page, "04-ultra")
      await button(activity, t("在右侧栏查看")).click()
      await expect(region).toContainText(t("进行中 · {n}").replace("{n}", "2"))
      await capture(page, "05-agents-active")
      workers.release()
      await waitForSavedReply(page, "核对完毕")
      await expect(region).toContainText(t("已完成 · {n}").replace("{n}", "2"))
      await expect(region).not.toContainText(t("进行中 · {n}").replace("{n}", "2"))
      await capture(page, "06-agents-done")
      await button(region, t("关闭右侧栏")).click()
      const input = page.locator("[data-chat-input]")
      await input.fill("确认价格")
      await expect(input).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(region).toHaveCount(0)
      await expect(button(page, t("确认并继续"))).toBeVisible()
      if (mobile) await button(page, t("打开对话列表")).click()
      await button(page, t("任务提醒")).click()
      const group = page.getByRole("group", { name: t("待你回复") })
      await expect(group.getByRole("menuitem", { name: "核对方案费用" })).toBeVisible()
      await capture(page, "07-inbox")
      await group.getByRole("menuitem").click()
      await button(page, t("确认并继续")).click()
      await waitForSavedReply(page, "已确认")
      expect(main).toHaveLength(7)
      expect(children).toHaveLength(2)
    })

    test("引用附件、选段追问和运行 Python", async ({ page, api }) => {
      await start(page)
      const bodies: string[] = []
      const code = '\x60\x60\x60python\nprint("Wheat", 6 * 7)\n\x60\x60\x60'
      await page.route(responses, route => {
        bodies.push(route.request().postData()!)
        return route.fulfill(turn(bodies.length === 1 ? "试验区平均温度为 20 °C。" : code))
      })
      const chooser = page.waitForEvent("filechooser")
      await (await openComposerMenu(page, t)).getByRole("menuitem", { name: t("上传图片和文件") }).click()
      await (await chooser).setFiles({ name: "weather.txt", mimeType: "text/plain", buffer: Buffer.from("20 °C") })
      await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
      const input = page.locator("[data-chat-input]")
      await input.fill("@")
      await expect(page.getByRole("option", { name: /weather.txt/ })).toBeVisible()
      await capture(page, "08-mention")
      await page.getByRole("option", { name: /weather.txt/ }).click()
      await input.press("Enter")
      await waitForSavedReply(page, "试验区平均温度为 20 °C。")
      expect(bodies[0]).toContain("weather.txt")
      await expect.poll(async () => (await storage(page, "threads"))[0].title).toBe("@weather.txt")
      await selectAnswer(page, "试验区平均温度为 20 °C。")
      await button(page, t("引用并追问")).click()
      await input.fill("演示计算")
      await expect(page.locator(".chat-composer")).toContainText("20 °C")
      await capture(page, "09-quote")
      await input.press("Enter")
      const runner = page.locator("[data-slot=code-runner]")
      await expect(runner).toContainText(t("未运行"))
      expect(bodies).toHaveLength(2)
      expect(bodies[1]).toContain("> 试验区平均温度为 20 °C。")
      expect(api.requests.filter(path => path.startsWith("/pyodide/"))).toEqual([])
      await button(runner, t("运行")).click()
      await expect(runner.locator("[data-slot=terminal-block]")).toContainText("Wheat 42", { timeout: 10000 })
      expect(api.requests.filter(path => path.startsWith("/pyodide/"))).toHaveLength(5)
      await capture(page, "21-python")
    })

    test("局部修改仅替换选段", async ({ page }) => {
      await start(page)
      const bodies: string[] = []
      const original = "观测数据\n\n测量结果"
      let id = ""
      await page.route(responses, route => {
        const body = route.request().postDataJSON()
        bodies.push(route.request().postData()!)
        if (bodies.length === 2) {
          const result = (body.input ?? body.messages).find((p: { type?: string; role?: string }) =>
            p.type === "function_call_output" || p.role === "tool")
          id = JSON.parse(JSON.parse(result.output ?? result.content).output).file_id
        }
        return route.fulfill(turn([
          [writeFile("trial.md", "report", original)], "记录已保存",
          [call("write_file", "partial", { file_id: id, base_version: 1, content: "12 mm" })], "已改好",
        ][bodies.length - 1]))
      })
      await page.getByRole("combobox").click()
      await page.getByRole("radio", { name: t("中"), exact: true }).click()
      await page.keyboard.press("Escape")
      await ask(page, "整理测量数据")
      await waitForSavedReply(page, "记录已保存")
      const panel = page.getByRole("region", { name: t("成果工作区") })
      if (mobile) await button(page, t("打开 {name}").replace("{name}", "trial.md")).click()
      else await button(panel, t("编辑")).click()
      const edit = panel.getByRole("textbox", { name: t("编辑稿") })
      await expect(edit).toHaveValue(original)
      await edit.evaluate((el: HTMLTextAreaElement) => {
        el.focus()
        el.setSelectionRange(el.value.indexOf("测量结果"), el.value.length)
      })
      await button(panel, t("要求修改这里")).click()
      await expect(panel.locator("blockquote")).toHaveText("测量结果")
      await panel.getByPlaceholder(t("需要怎样修改？")).fill("改为降雨量")
      await capture(page, "10-revise")
      await button(panel, t("发送修改要求")).click()
      await waitForSavedReply(page, "已改好")
      expect(bodies).toHaveLength(4)
      expect(bodies[2]).toContain("测量结果")
      expect(bodies[2]).not.toContain("观测数据")
      await button(panel, t("加载最新版本") + " · v2").click()
      await expect(edit).toHaveValue("观测数据\n\n12 mm")
    })

    test("记忆、用量、全文搜索与锁定", async ({ page }) => {
      await start(page)
      const bodies: string[] = []
      await page.route(responses, route => {
        bodies.push(route.request().postData()!)
        const result = route.request().postDataJSON().stream ? "样地编号 Quasar" : '["偏好公制单位"]'
        const usage = { input_tokens: 9, output_tokens: 5 }
        return route.fulfill({ json: { ...turn(result).json, usage } })
      })
      const dialog = await settings(page, "个性化")
      await button(dialog, t("{label}，{value}").replace("{label}", t("记忆")).replace("{value}", t("停用"))).click()
      await page.getByRole("menuitemradio", { name: t("开启"), exact: true }).click()
      await button(dialog, t("关闭")).click()
      await ask(page, "偏好公制单位")
      await button(page, t("已更新记忆")).click()
      await expect(dialog).toContainText("偏好公制单位")
      await capture(page, "13-memory")
      await selectCategory(page, "用量", t)
      await expect(dialog.getByRole("table", { name: t("按会话") }).getByRole("cell")).toHaveText(["2", "18", "10", "0", "28"])
      await expect(dialog.getByRole("img", { name: t("每日 token 用量") })).toBeVisible()
      await capture(page, "14-usage")
      await selectCategory(page, "数据", t)
      await dialog.getByLabel("PIN", { exact: true }).fill("1234")
      await button(dialog, t("设置 PIN")).click()
      await expect(button(dialog, t("清除 PIN 并解锁全部对话"))).toBeVisible()
      await button(dialog, t("关闭")).click()
      await page.keyboard.press("Control+k")
      const search = page.getByRole("combobox", { name: t("搜索对话内容") })
      await search.fill("quasar")
      await expect(page.getByRole("option")).toContainText("偏好公制单位")
      await capture(page, "11-search")
      await page.keyboard.press("Escape")
      await more(page, "偏好公制单位", "锁定对话")
      await expect(page.getByText("样地编号 Quasar")).toHaveCount(0)
      await expect.poll(async () => (await storage(page, "threads"))[0].custom.locked).toBe(true)
      await page.reload()
      if (mobile) await button(page, t("打开对话列表")).click()
      await button(page, t("已锁定的对话")).click()
      await expect(page.getByLabel("PIN", { exact: true })).toBeEnabled()
      await expect(button(page, t("解锁"))).toBeVisible()
      await capture(page, "12-locked")
      expect(bodies).toHaveLength(2)
    })

    test("定时检查管理、编辑页面并离线打开导出文件", async ({ page, browser }) => {
      await start(page)
      let requests = 0
      await page.route(responses, route => {
        requests++
        return route.fulfill(turn("观测日为周五。"))
      })
      await ask(page, "田间观测")
      await waitForSavedReply(page, "观测日为周五。")
      await more(page, "田间观测", "定时检查")
      const dialog = page.getByRole("dialog", { name: t("定时检查") })
      await dialog.getByRole("spinbutton").fill("30")
      await dialog.getByRole("textbox", { name: t("提问"), exact: true }).fill("复核观测时间")
      await button(dialog, t("保存")).click()
      await expect(dialog).toHaveCount(0)
      if (mobile && await button(page, t("任务提醒")).isVisible()) await page.keyboard.press("Escape")
      const management = await settings(page, "定时检查")
      await expect(management).toContainText(t("仅在本页面打开时运行"))
      const schedule = management.locator("[data-slot=schedule-card]")
      await expect(schedule).toContainText("复核观测时间")
      await expect(schedule).toContainText(t("每 {n} 分钟").replace("{n}", "30"))
      await expect(schedule.getByRole("switch")).toBeChecked()
      await capture(page, "19-schedule")
      await button(management, t("关闭")).click()
      await button(page.locator("[data-role=assistant]"), t("更多")).click()
      await page.getByRole("menuitem", { name: t("添加到页面") }).click()
      await button(page.getByRole("dialog"), t("新建页面")).click()
      const title = page.getByLabel(t("页面标题"))
      await title.fill("田间日记")
      const paragraph = page.locator("[data-block=paragraph] textarea").last()
      await paragraph.fill("记录时间为 08:00")
      await title.focus()
      await expect(title).toHaveValue("田间日记")
      await expect(paragraph).toHaveValue("记录时间为 08:00")
      await capture(page, "17-pages")
      await button(page, t("导出为…")).click()
      const bytes = await download(page, page.getByRole("menuitem", { name: t("导出离线文件") }), "田间日记.html")
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true,
        colorScheme: color, viewport: page.viewportSize() })
      const requestsWhenOffline: string[] = []
      context.on("request", req => requestsWhenOffline.push(req.url()))
      const offline = await context.newPage()
      await offline.setContent(bytes.toString())
      await expect(offline.getByRole("heading", { name: "田间日记" })).toBeVisible()
      await expect(offline.getByText("记录时间为 08:00")).toBeVisible()
      await expect(offline.locator("script,iframe,link")).toHaveCount(0)
      await expect(offline.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)")
      await expect(offline.getByText("记录时间为 08:00")).toHaveCSS("color", "rgb(25, 25, 25)")
      await capture(offline, "18-offline")
      expect(requestsWhenOffline).toEqual([])
      await context.close()
      expect(requests).toBe(1)
    })

    test("研究报告可见真实引用，下一问小工具能交互", async ({ page }) => {
      await start(page)
      const url = "https://example.test/rain"
      const report = "# 降雨观测\n\n1. 试验区降雨量为 12 mm [1]\n\n[1] 气象站 " + url
      let searches = 0
      const requests: string[] = []
      const block = (name: string, body: string) => "\x60\x60\x60" + name + "\n" + body + "\n\x60\x60\x60"
      const chart = JSON.stringify({ type: "bar", title: "Rainfall (mm)", x: ["April", "May"], series: [{ name: "Field", data: [8, 12] }] })
      const widget = '<button onclick="this.textContent=24">12 × 2</button>'
      await page.route(site.apiBase + "/v1/alpha/search", route => {
        searches++
        return route.fulfill({ json: { output: "\ue200cite\ue202turn0search0\ue201 12 mm " + url, results: [{ title: "气象站", url }] } })
      })
      await page.route(responses, route => {
        requests.push(route.request().postData()!)
        return route.fulfill(turn([
          [call("web_run", "web", { search_query: [{ q: "降雨" }] })],
          [call("update_plan", "p", { steps: [{ id: "s", title: "降雨", status: "completed", resultCallId: "web" }] }),
            writeFile("rainfall.md", "save", report)],
          "交付降雨观测报告", block("chart", chart) + "\n\n" + block("html-widget", widget),
        ][requests.length - 1]))
      })
      await page.locator("[data-chat-input]").fill("/research")
      await page.getByRole("option", { name: new RegExp(t("深度研究")) }).click()
      await expect(button(page, t("取消深度研究"))).toHaveAttribute("aria-pressed", "true")
      await ask(page, "调研本月降雨")
      await waitForSavedReply(page, "交付降雨观测报告")
      const toggle = page.locator("[data-slot=run-activity]").getByRole("button", { name: t("已搜索 · 1 个来源") })
      await toggle.click()
      await expect(page.locator("[data-slot=run-activity]")).toContainText(t("已完成 {done}/1 章").replace("{done}", "1"))
      const found = page.locator("[data-slot=run-activity] details").filter({ hasText: "12 mm" })
      await expect(found.getByText("12 mm")).toBeHidden()
      await found.locator("summary").click()
      await expect(found.getByText("12 mm")).toBeVisible()
      await expect(found).not.toContainText("turn0search0")
      await toggle.click()
      expect(searches).toBe(1)
      expect(requests).toHaveLength(3)
      expect(requests[1]).toContain(url)
      const panel = page.getByRole("region", { name: t("成果工作区") })
      if (mobile) {
        await button(page, t("打开 {name}").replace("{name}", "rainfall.md")).click()
        await button(panel, t("预览")).click()
      }
      await expect(panel.getByRole("heading", { name: "降雨观测" })).toBeVisible()
      await expect(panel.getByRole("link", { name: url })).toHaveAttribute("href", url)
      await capture(page, "15-research")
      await button(panel, t("关闭工作区")).click()
      await ask(page, "演示两倍计算")
      await expect(page.getByRole("img", { name: "Rainfall (mm)" })).toBeVisible()
      const outer = page.locator("[data-slot=web-preview] iframe")
      const inner = outer.contentFrame().locator("iframe")
      for (const frame of [outer, inner]) await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
      await inner.contentFrame().getByRole("button", { name: "12 × 2" }).click()
      await expect(inner.contentFrame().getByRole("button", { name: "24" })).toBeVisible()
      await capture(page, "16-widget")
      expect(requests).toHaveLength(4)
      expect(requests[3]).not.toContain("update_plan")
    })

    test("仅在接受并授权后写回模拟目录", async ({ page }) => {
      await directory(page)
      await start(page)
      const requests: string[] = []
      await page.route(responses, route => {
        requests.push(route.request().postData()!)
        return route.fulfill(turn([
          [call("list_files", "files", {}), call("read_file", "read", { file_id: "F1", version: 1 })],
          [proposed("F1", "after-a\n")], "修改建议已就绪",
        ][requests.length - 1]))
      })
      await (await openComposerMenu(page, t)).getByRole("menuitemcheckbox", { name: t("编程") }).click()
      await (await openComposerMenu(page, t)).getByRole("menuitem", { name: t("打开文件夹") }).click()
      await expect(page.locator("summary")).toContainText(t("已读取 AGENTS.md"))
      await ask(page, "检查文件入口")
      await waitForSavedReply(page, "修改建议已就绪")
      expect(requests).toHaveLength(3)
      expect(requests[1]).toContain("before-a")
      expect(requests.join("")).not.toContain("ignored-data")
      const panel = page.getByRole("region", { name: t("成果工作区") })
      if (mobile) await button(page, t("打开 {name}").replace("{name}", "src/a.ts")).click()
      await button(panel, t("接受 {name}").replace("{name}", "src/a.ts")).click()
      expect(await page.evaluate(() => window.folderMock.writes)).toEqual([])
      await button(panel, t("写回文件夹")).click()
      await expect(panel).toContainText("src/a.ts · " + t("已写回"))
      expect(await page.evaluate(() => window.folderMock)).toMatchObject({
        permissions: ["readwrite"], writes: ["1/src/a.ts"], text: { "src/a.ts": "after-a\n", "src/b.ts": "before-b" },
      })
      await capture(page, "20-folder")
    })
  })
}
