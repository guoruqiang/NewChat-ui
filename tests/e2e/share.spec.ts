import { expect, type Browser } from "@playwright/test"
import { picture } from "../../src/test/office"
import { site, test, waitForSavedReply } from "./mock-api"
import { action, button, download, edit, history, writeFile } from "./artifact-fixtures"
import { ask, responses, setup, shot, turn } from "./task-fixtures"

const content = ["## 田间观测", "样本 **结论** $x^2$", picture, "```js\nconst total = 12\n```",
  "sk&#45;example Bearer&#32;example", "[记录](https://example.test/private?token=sk-browser-test)", "<script>bad()</script>"].join("\n\n")

async function verify(browser: Browser, bytes: Buffer, title: string, fromChat = false) {
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" })
  await context.setOffline(true)
  const requests: string[] = []
  context.on("request", req => requests.push(req.url()))
  const page = await context.newPage()
  const html = bytes.toString()
  expect(html).not.toMatch(/https?:\/\/|<script|sk-browser-test|sk-example|Bearer example|另一个分支|版本二|前台草稿|@font-face|url\(/i)
  await page.setContent(html)
  await expect(page).toHaveTitle(title)
  const header = page.locator("header")
  await expect(header).toContainText(site.name)
  await expect(header).toContainText("导出时间")
  await expect(header.locator("h1")).toHaveText(title)
  await expect(page.getByRole("heading", { name: "田间观测" })).toBeVisible()
  await expect(page.locator("strong")).toHaveText("结论")
  await expect(page.locator("pre span[style]").first()).toHaveText("const")
  await expect(page.locator(".katex-html")).toBeVisible()
  await expect(page.locator("img")).toHaveJSProperty("naturalWidth", 24)
  await expect(page.locator("script,a,link,iframe,object,embed")).toHaveCount(0)
  if (fromChat) {
    await expect(page.locator("article > h2:first-child")).toHaveText(["用户", "助手"])
    await shot(page, "BG/share-offline")
  }
  expect(requests).toEqual([])
  await context.close()
}

test("当前分支、非当前会话和页面在断网且禁脚本时都有图片、公式与代码", async ({ page, api, browser }) => {
  await setup(page, 1280, "light", "")
  api.reply = "另一个分支"
  await ask(page, "观测摘要")
  await waitForSavedReply(page, api.reply)
  api.reply = content
  const assistant = page.locator("[data-role=assistant]")
  await button(assistant, "重新生成").click()
  await waitForSavedReply(page, content)
  const row = page.locator('[data-slot="aui_thread-list-item"]:visible').filter({ hasText: "观测摘要" })
  const offline = page.getByRole("menuitem", { name: "导出离线文件" })
  await row.hover()
  await button(row, "更多操作").click()
  await shot(page, "BG/share-menu")
  await verify(browser, await download(page, offline, "观测摘要.html"), "观测摘要", true)
  await button(assistant, "更多").click()
  await page.getByRole("menuitem", { name: "添加到页面" }).click()
  await button(page.getByRole("dialog"), "新建页面").click()
  await page.getByLabel("页面标题").fill("摘要页面")
  await button(page, "导出为…").click()
  await verify(browser, await download(page, offline, "摘要页面.html"), "摘要页面")
  await button(page.getByRole("navigation", { name: "对话列表" }), "新对话").click()
  await page.locator("[data-chat-input]").fill("前台草稿")
  await row.hover()
  await button(row, "更多操作").click()
  await verify(browser, await download(page, offline, "观测摘要.html"), "观测摘要", true)
  await expect(page.locator("[data-chat-input]")).toHaveValue("前台草稿")
  expect(api.chats).toHaveLength(2)
})

test("成果下载所选历史版本的独立离线文件", async ({ page, browser }) => {
  let step = 0
  const name = "报告.md"
  await page.route(responses, route => route.fulfill(turn("responses", [
    [writeFile(name, "doc", content)], "完成",
  ][step++])))
  await setup(page, 1280, "dark", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "制作报告")
  await waitForSavedReply(page, "完成")
  await action(page, "编辑").click()
  await edit(page).fill("版本二")
  await action(page, "保存修改").click()
  await expect(history(page)).toHaveValue("2")
  await history(page).selectOption("1")
  await action(page, "下载").click()
  await shot(page, "BG/share-artifact")
  const bytes = await download(page, page.getByRole("menuitem", { name: "导出离线文件" }), name + ".html")
  await verify(browser, bytes, name)
  expect(step).toBe(2)
})
