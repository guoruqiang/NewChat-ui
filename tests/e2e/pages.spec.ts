import { expect } from "@playwright/test"
import JSZip from "jszip"
import { png } from "../../src/test/office"
import { site, test, waitForSavedReply } from "./mock-api"
import { ask, latch, responses, setup, shot, turn } from "./task-fixtures"
import { button, download, exportAll, panel, restoreAll, writeFile } from "./artifact-fixtures"

test("新建、排序、表格和图片、追加回答、刷新、备份恢复和三种文档导出", async ({ page, api }) => {
  await page.addInitScript(() => {
    const append = Node.prototype.appendChild
    Node.prototype.appendChild = function<T extends Node>(this: Node, node: T): T {
      const result = append.call(this, node) as T
      if (node instanceof HTMLIFrameElement && node.contentWindow && node.getAttribute("aria-hidden") === "true") {
        node.contentWindow.print = () => {
          const doc = node.contentDocument!
          document.documentElement.dataset.printed = doc.body.innerText + " 图片宽 " + doc.images[0].naturalWidth
        }
      }
      return result
    }
  })
  api.reply = "## 核对结论\n\n> 原始摘录\n\n- 甲\n- 乙"
  await setup(page, 1280, "light", "")
  await ask(page, "调研摘要")
  await waitForSavedReply(page, api.reply)
  const input = page.locator("[data-chat-input]")
  await input.fill("前台草稿")
  const pages = button(page, "页面")
  await pages.click()
  await button(page, "新建页面").click()
  await page.getByLabel("页面标题").fill("研究记录")
  const paragraph = page.locator("[data-block=paragraph] textarea")
  await paragraph.focus()
  await paragraph.dispatchEvent("compositionstart")
  await page.keyboard.insertText("/")
  await paragraph.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 })
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(paragraph).toHaveValue("/")
  await paragraph.dispatchEvent("compositionend", { data: "/" })
  await paragraph.fill("")
  await paragraph.fill("/")
  await expect(page.getByRole("option")).toHaveCount(7)
  await page.getByRole("option", { name: "表格" }).click()
  await page.getByLabel("第 1 行第 1 列").fill("日期")
  await page.getByLabel("第 1 行第 2 列").fill("预算")
  await page.getByLabel("第 2 行第 1 列").fill("周五")
  await page.getByLabel("第 2 行第 2 列").fill("125.5")
  await button(page, "添加内容块").click()
  await paragraph.fill("/")
  await page.getByRole("option", { name: "图片" }).click()
  const image = page.locator("[data-block=image]")
  await image.locator("input").setInputFiles({ name: "图.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  await expect(image.locator("img")).toHaveJSProperty("naturalWidth", 24)
  await button(image, "内容块操作").click()
  await page.getByRole("menuitem", { name: "上移" }).click()
  const blocks = page.locator("[data-block]")
  await expect(blocks.first()).toHaveAttribute("data-block", "image")
  await image.locator("[draggable]").dragTo(page.locator("[data-block=table]"))
  await expect(blocks.first()).toHaveAttribute("data-block", "table")
  await button(page, "返回页面列表").click()
  await button(page, "返回对话").click()
  await expect(input).toHaveValue("前台草稿")
  await button(page.locator("[data-role=assistant]"), "更多").click()
  await page.getByRole("menuitem", { name: "添加到页面" }).click()
  await button(page.getByRole("dialog"), "研究记录").click()
  await expect(page.locator("[data-block=heading] textarea")).toHaveValue("核对结论")
  await expect(page.locator("[data-block=list] textarea")).toHaveValue("甲\n乙")
  await shot(page, "BG/pages-1280-light")
  await page.reload()
  await pages.click()
  await button(page, "研究记录").click()
  await expect(page.getByLabel("第 2 行第 2 列")).toHaveValue("125.5")
  await expect(image.locator("img")).toHaveJSProperty("naturalWidth", 24)
  await expect(page.locator("[data-block=quote] textarea")).toHaveValue("原始摘录")
  const menu = button(page, "导出为…")
  await menu.click()
  const md = await download(page, page.getByRole("menuitem", { name: "Markdown" }), "研究记录.md")
  expect(md.toString()).toContain("| 周五 | 125.5 |")
  expect(md.toString()).toContain("## 核对结论")
  expect(md.toString()).not.toContain("前台草稿")
  await menu.click()
  const doc = await download(page, page.getByRole("menuitem", { name: "DOCX" }), "研究记录.docx")
  const zip = await JSZip.loadAsync(doc)
  const xml = await zip.file("word/document.xml")!.async("string")
  expect(xml).toContain("125.5")
  expect(xml).toContain("核对结论")
  expect(zip.file(/^word\/media\//)).toHaveLength(1)
  await menu.click()
  await page.getByRole("menuitem", { name: "PDF" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-printed", /研究记录[\s\S]*125.5[\s\S]*图片宽 24/)
  const backup = await exportAll(page)
  expect(backup.pages).toHaveLength(1)
  expect(backup.pages[0].blocks[2].source).toEqual({ threadId: "0", messageId: expect.any(String) })
  await restoreAll(page, backup)
  await button(page.getByRole("dialog"), "关闭").click()
  await button(page, "返回页面列表").click()
  await expect(button(page, "研究记录")).toHaveCount(2)
  await button(page, "研究记录").first().click()
  await button(page, "删除页面").click()
  await button(page, "确认删除").click()
  await expect(button(page, "研究记录")).toHaveCount(1)
  expect(api.chats).toHaveLength(1)
})

test("/page 取最近回答，只送选区，失败保留原文并显示脱敏的上游说明", async ({ page, api }) => {
  await setup(page, 1280, "dark", "")
  await ask(page, "其他对话内容")
  await waitForSavedReply(page, api.reply)
  api.reply = "前段需要替换尾段"
  await ask(page, "第二次提问")
  await waitForSavedReply(page, api.reply)
  await page.locator("[data-chat-input]").fill("/page")
  await page.getByRole("option", { name: /page/ }).click()
  await button(page.getByRole("dialog"), "新建页面").click()
  const field = page.locator("[data-block=paragraph] textarea")
  await expect(field).toHaveValue(api.reply)
  await field.evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(2, 6) })
  await button(page, "请模型改写").click()
  await page.getByLabel("需要怎样修改？").fill("更精简")
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(calls.length === 1 ? {
      status: 429, json: { error: { message: "额度不足 sk-browser-test" } },
    } : turn("responses", "替换后"))
  })
  const submit = button(page, "发送修改要求")
  await submit.click()
  await expect(page.getByRole("alert")).toContainText(/429.*额度不足.*已隐藏/)
  await expect(field).toHaveValue(api.reply)
  await shot(page, "BG/rewrite-1280-dark")
  await submit.click()
  await expect(field).toHaveValue("前段替换后尾段")
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(JSON.parse(call)).toMatchObject({ model: site.defaultModel, stream: false, store: false })
    expect(call).toContain("需要替换")
    expect(call).toContain("更精简")
    expect(call).not.toMatch(/其他对话内容|前段|尾段|第二次提问|write_file/)
  }
})

test("英文手机页面的斜杠菜单、代码高亮、粘贴图片和返回", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
  await setup(page, 390, "dark", "")
  await button(page, "Open chat history").click()
  await expect(button(page, "Search chats")).toBeVisible()
  await button(page, "Pages").click()
  await button(page, "New page").click()
  await page.getByLabel("Page title").fill("Research notes")
  const paragraph = page.locator("[data-block=paragraph] textarea")
  await paragraph.fill("/")
  await expect(page.getByRole("option", { name: "Table", exact: true })).toBeVisible()
  await expect(paragraph).toHaveAttribute("aria-controls", (await page.getByRole("listbox").getAttribute("id"))!)
  await shot(page, "BG/slash-390-dark")
  await paragraph.press("ArrowUp")
  await paragraph.press("ArrowUp")
  await paragraph.press("ArrowUp")
  await expect(paragraph).toHaveAttribute("aria-activedescendant", (await page.getByRole("option", { name: "Code", exact: true }).getAttribute("id"))!)
  await paragraph.press("Enter")
  await page.getByLabel("Code language").fill("javascript")
  await page.locator("[data-block=code] textarea").fill("const total = 1")
  await button(page, "Done").click()
  await expect(button(page, "Edit code").locator("span[style]").first()).toBeVisible()
  await button(page, "Edit code").click()
  await expect(page.locator("[data-block=code] textarea")).toHaveValue("const total = 1")
  await button(page, "Done").click()
  await button(page, "Add block").click()
  await paragraph.evaluate((node, data) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], "trial.png", { type: "image/png" }))
    node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }))
  }, png)
  await expect(page.locator("[data-block=image] img")).toHaveJSProperty("naturalWidth", 24)
  await shot(page, "BG/pages-390-dark")
  await button(page, "Back to pages").click()
  await button(page, "Back to chat").click()
  await expect(page.locator("[data-chat-input]")).toBeVisible()
})

test("编辑页面时原会话完成也不打开成果，返回对话才清除未读", async ({ page }) => {
  const hold = latch()
  let calls = 0
  await page.route(responses, async route => {
    if (++calls === 2) await hold.ready
    await route.fulfill(turn("responses", calls === 1 ? [writeFile("结果.md", "out", "# 整理结果")] : "任务完成了"))
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "整理文件")
  await expect.poll(() => calls).toBe(2)
  await button(page, "页面").click()
  await button(page, "新建页面").click()
  const text = page.getByLabel("段落")
  await text.fill("手写内容")
  hold.release()
  await waitForSavedReply(page, "任务完成了")
  await expect(page).toHaveTitle("(1) " + site.name)
  await expect(text).toHaveValue("手写内容")
  await expect(panel(page)).toHaveCount(0)
  await button(page, "返回页面列表").click()
  await expect(page).toHaveTitle("(1) " + site.name)
  await button(page, "返回对话").click()
  await expect(page).toHaveTitle(site.name)
  await expect(page.getByText("任务完成了")).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  expect(calls).toBe(2)
})

test("改写可用关闭与 Esc 取消，另一标签的编辑优先于迟到改写及旧块列表", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await button(page, "页面").click()
  await button(page, "新建页面").click()
  await page.getByLabel("页面标题").fill("协作记录")
  const text = page.getByLabel("段落", { exact: true })
  await text.fill("前面原文后面")
  await button(page, "添加内容块").click()
  await text.last().fill("原始第二段")
  const other = await page.context().newPage()
  await other.goto("/")
  await button(other, "页面").click()
  await button(other, "协作记录").click()
  const otherText = other.getByLabel("段落", { exact: true })
  await expect(otherText.last()).toHaveValue("原始第二段")
  const holds = [latch(), latch(), latch()]
  let calls = 0
  await page.route(responses, async route => {
    await holds[calls++].ready
    await route.fulfill(turn("responses", "迟到的替换"))
  })
  for (const [index, hold] of holds.entries()) {
    await text.first().evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(2, 4) })
    await button(page, "请模型改写").click()
    const dialog = page.getByRole("dialog", { name: "请模型改写" })
    await dialog.getByLabel("需要怎样修改？").fill("改写")
    const aborted = index < 2 && page.waitForEvent("requestfailed", req => req.url() === responses)
    await button(dialog, "发送修改要求").click()
    await expect.poll(() => calls).toBe(index + 1)
    if (index === 0) await page.keyboard.press("Escape")
    if (index === 1) await button(dialog, "关闭").click()
    if (index === 2) await otherText.last().fill("另一标签的新内容")
    hold.release()
    if (aborted) await aborted
    await expect(dialog).toHaveCount(0)
    await expect(text.first()).toHaveValue("前面原文后面")
  }
  await expect(page.getByRole("alert")).toHaveText("页面已更改，请重新操作。")
  await expect(text.last()).toHaveValue("另一标签的新内容")
  await text.first().fill("正确的最新内容")
  await otherText.last().fill("即将被拒绝的旧编辑")
  await expect(other.getByRole("alert")).toHaveText("页面已更改，请重新操作。")
  await expect(otherText.first()).toHaveValue("正确的最新内容")
  await expect(otherText.last()).toHaveValue("另一标签的新内容")
  await other.reload()
  await button(other, "页面").click()
  await button(other, "协作记录").click()
  await expect(otherText.first()).toHaveValue("正确的最新内容")
  await expect(otherText.last()).toHaveValue("另一标签的新内容")
})

test("浏览器仍能解码的尾部损坏 PNG 无法覆盖原图，页面可重开和备份", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await button(page, "页面").click()
  await button(page, "新建页面").click()
  await page.getByLabel("页面标题").fill("图像记录")
  await page.getByLabel("段落").fill("/")
  await page.getByRole("option", { name: "图片" }).click()
  const input = page.locator("[data-block=image] input")
  await expect(input.locator("..")).not.toHaveAttribute("tabindex", "0")
  await input.focus()
  await expect(input).toBeFocused()
  await input.setInputFiles({ name: "原图.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  const image = page.locator("[data-block=image] img")
  await expect(image).toHaveJSProperty("naturalWidth", 24)
  // 16×16 棋盘 PNG 末尾多一字节，体积小于 WebP 压缩结果，浏览器会保留原件。
  const damaged = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQAQAAAAA3iMLMAAAAEUlEQVR4nGMMZWAJZWAkmgQAhjAFeanSohkAAAAASUVORK5CYIJ4"
  expect(await page.evaluate(async raw => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(raw), c => c.charCodeAt(0))]))
    const width = bitmap.width
    bitmap.close()
    return width
  }, damaged)).toBe(16)
  await input.setInputFiles({ name: "损坏.png", mimeType: "image/png", buffer: Buffer.from(damaged, "base64") })
  await expect(page.getByRole("alert")).toHaveText("图片压缩失败，请换一张图片。")
  await expect(image).toHaveJSProperty("naturalWidth", 24)
  await page.reload()
  await button(page, "页面").click()
  await button(page, "图像记录").click()
  await expect(image).toHaveJSProperty("naturalWidth", 24)
  const backup = await exportAll(page)
  expect(backup.pages[0].blocks[0].text).toBe("原图.png")
})

for (const append of [false, true]) {
  test((append ? "追加回答" : "新建页面") + " 写入失败不残留副本，重试只保存一次，编辑失败保留输入", async ({ page, api }) => {
    await setup(page, 1280, "light", "")
    api.reply = "仅追加一次"
    await ask(page, "回答")
    await waitForSavedReply(page, api.reply)
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function(data, key) {
        if (String(key).endsWith(":pages") && document.body.dataset.failPage) {
          delete document.body.dataset.failPage
          throw new DOMException("", "QuotaExceededError")
        }
        return put.call(this, data, key)
      }
    })
    const fail = () => page.evaluate(() => { document.body.dataset.failPage = "yes" })
    await button(page, "页面").click()
    if (append) {
      await button(page, "新建页面").click()
      await page.getByLabel("页面标题").fill("要追加的页面")
      await button(page, "返回页面列表").click()
      await button(page, "返回对话").click()
      await page.locator("[data-chat-input]").fill("/page")
      await page.getByRole("option", { name: /page/ }).click()
    }
    const submit = button(page, append ? "要追加的页面" : "新建页面")
    await fail()
    await submit.click()
    await expect(page.getByRole("alert")).toContainText("本机记录保存失败")
    await expect(button(page, "未命名页面")).toHaveCount(0)
    await submit.click()
    const title = page.getByLabel("页面标题")
    await expect(title).toBeVisible()
    if (append) await expect(page.locator("[data-block=paragraph] textarea")).toHaveCount(2)
    await fail()
    await title.fill("编辑中的标题")
    await expect(page.getByRole("alert")).toContainText("本机记录保存失败")
    await expect(title).toHaveValue("编辑中的标题")
    await button(page, "返回页面列表").click()
    await button(page, "新建页面").click()
    await title.fill("另外一页")
    await button(page, "返回页面列表").click()
    await button(page, "编辑中的标题").click()
    await expect(title).toHaveValue("编辑中的标题")
    await expect(page.getByRole("alert")).toContainText("本机记录保存失败")
    await title.fill("最终标题")
    await expect(page.getByRole("alert")).toHaveCount(0)
    await page.reload()
    await button(page, "页面").click()
    await button(page, "最终标题").click()
    if (append) {
      const paragraphs = page.locator("[data-block=paragraph] textarea")
      await expect(paragraphs).toHaveCount(2)
      await expect(paragraphs.last()).toHaveValue(api.reply)
    }
    expect(api.chats).toHaveLength(1)
  })
}
