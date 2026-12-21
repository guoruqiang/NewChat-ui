import { mkdir, writeFile as writeBytes } from "node:fs/promises"
import { expect } from "@playwright/test"
import JSZip from "jszip"
import { deck, png, report, sheet } from "../../src/test/office"
import { openComposerMenu, selectCategory } from "./controls"
import { test, waitForSavedReply } from "./mock-api"
import { ask, responses, setup, shot, turn } from "./task-fixtures"
import { action, button, closeFile, download, edit, openFile, panel, writeFile } from "./artifact-fixtures"

test.use({ features: { unified: false, autoOpen: false } })

const files = [
  { name: "调查报告.md", text: report, format: "docx", path: "word/document.xml", expected: "玉米 &amp; 小麦" },
  { name: "比较结果.csv", text: sheet, format: "xlsx", path: "xl/worksheets/sheet1.xml", expected: "2026-02-29" },
  { name: "演示提纲.slides.md", text: deck, format: "pptx", path: "ppt/slides/slide1.xml", expected: "玉米 &amp; 小麦" },
]
const finish = "三份成果已就绪，内容包含中英文样例。"

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  test("三种办公文件先预览再下载，英文数字与中文名原样保留 " + width + color, async ({ page, api }) => {
    let count = 0
    await page.route(responses, route => route.fulfill(turn("responses", count++ === 0
      ? files.map(f => writeFile(f.name, f.format, f.text)) : finish)))
    await setup(page, width, color)
    const requested = () => api.requests.filter(path => /\/(?:jszip\.min|word|workbook|presentation|workspace|generate|package)-[^/]+\.js/.test(path))
    expect(requested()).toEqual([])
    await ask(page, "生成报告、表格和按页大纲")
    await waitForSavedReply(page, finish)
    expect(requested()).toEqual([])
    for (const f of files) {
      await openFile(page, f.name)
      await expect(edit(page)).toHaveValue(f.text)
      await action(page, "导出为…").click()
      const preview = panel(page).getByRole("region", { name: "结构预览" })
      await expect(preview).toBeVisible()
      await expect(preview).toContainText(f.format === "xlsx" ? "名称 Name" : "Field trial")
      await expect(panel(page).getByLabel("办公格式")).toHaveValue(f.format)
      if (f.format === "docx") expect(requested().filter(p => /jszip|word-|presentation|workbook|package-|generate-/.test(p))).toEqual([])
      if (f.format === "pptx") await expect(preview.getByRole("article").nth(1)).toBeVisible()
      await shot(page, "AT/" + f.format + "-" + width + "-" + color)
      const name = f.name.replace(/(?:\.slides)?\.[^.]+$/, "") + "." + f.format
      const bytes = await download(page, action(page, "下载 " + f.format.toUpperCase() + " 文件"), name)
      const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
      const xml = await zip.file(f.path)!.async("string")
      expect(xml).toContain(f.expected)
      if (f.format === "xlsx") {
        expect(xml).toContain("=HYPERLINK")
        expect(xml).not.toContain("<f>")
      } else expect(await zip.file(/media\/image1\.png/)[0].async("base64")).toBe(png)
      if (width === 1280 && color === "light") {
        await mkdir("test-results/AT/files", { recursive: true })
        await writeBytes("test-results/AT/files/" + name, bytes)
      }
      await action(page, "返回编辑").click()
      await expect(edit(page)).toHaveValue(f.text)
      await closeFile(page)
    }
    expect(requested().filter(path => path.includes("jszip.min-"))).toHaveLength(1)
    expect(count).toBe(2)
  })
}

test("办公导出单独停用不影响读取和下载编辑稿，普通聊天不加载导出器", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  await ask(page, "普通聊天")
  await waitForSavedReply(page, api.reply)
  expect(api.chats).toHaveLength(1)
  expect(api.requests.join()).not.toMatch(/\/(?:jszip\.min|word|workbook|presentation|workspace|generate|package)-[^/]+\.js/)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  await button(settings, "办公文件导出，开启").click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await button(settings, "关闭").click()
  await (await openComposerMenu(page)).getByRole("menuitemradio", { name: "工作", exact: true }).click()
  let count = 0
  await page.route(responses, route => route.fulfill(turn("responses", count++ === 0
    ? [writeFile("原稿.md", "draft", "正文")] : finish)))
  await ask(page, "写一份报告")
  await waitForSavedReply(page, finish)
  await openFile(page, "原稿.md")
  await expect(edit(page)).toHaveValue("正文")
  await expect(action(page, "导出为…")).toHaveCount(0)
  expect((await download(page, action(page, "下载编辑稿"), "原稿.md")).toString()).toBe("正文")
})

test("故障只提示重试，插入图片后可导出，超限仍保留并下载原稿", async ({ page }) => {
  let count = 0
  await page.route(responses, route => route.fulfill(turn("responses", count++ === 0
    ? [writeFile("演练.md", "trial", "# 演练")] : finish)))
  await setup(page)
  await ask(page, "整理演练说明")
  await waitForSavedReply(page, finish)
  await openFile(page, "演练.md")
  await panel(page).getByLabel("本机图片").setInputFiles({ name: "插图.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  await expect(edit(page)).toHaveValue(/data:image\/png/)
  await action(page, "导出为…").click()
  await expect(panel(page).getByRole("img", { name: "插图.png" })).toBeVisible()
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = obj => {
      URL.createObjectURL = create
      if (obj instanceof File) throw new Error("模拟浏览器拒绝保存")
      return create(obj)
    }
  })
  let downloads = 0
  page.on("download", () => downloads++)
  await action(page, "下载 DOCX 文件").click()
  await expect(panel(page).getByText(/生成失败/)).toBeVisible()
  await expect(panel(page).getByRole("link")).toHaveCount(0)
  expect(downloads).toBe(0)
  const out = await download(page, action(page, "重新导出"), "演练.docx")
  expect((await JSZip.loadAsync(out)).file("word/media/image1.png")).toBeTruthy()
  expect(downloads).toBe(1)
  await action(page, "返回编辑").click()
  const long = "段落\n---\n".repeat(251)
  await edit(page).fill(long)
  await action(page, "导出为…").click()
  await expect(panel(page).getByRole("alert")).toContainText("内容超过导出上限")
  await expect(action(page, "下载 DOCX 文件")).toHaveCount(0)
  expect((await download(page, action(page, "下载编辑稿"), "演练.md")).toString()).toBe(long)
  await action(page, "返回编辑").click()
  await expect(edit(page)).toHaveValue(long)
  expect(count).toBe(2)
})
