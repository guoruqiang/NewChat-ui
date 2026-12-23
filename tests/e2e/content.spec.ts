import { expect, type Page } from "@playwright/test"
import { emptyPdf } from "../../src/features/attachments/limits"
import { makePdf, makeWord } from "./fixtures"
import { expectUpload, openComposerMenu, signInFromDialog } from "./controls"
import { home, site, test, type MockApi } from "./mock-api"

const textLimit = site.maxDocumentChars
const truncationNote = `文件较长，已截取前 ${textLimit} 个字符。`

const example = [
  "**水稻试验**　收益为 $x^2$，对照组为 \\(a+b\\)。",
  "$$\\sum_{i=1}^n x_i$$",
  "\\[y=2x+1\\]",
  "```python\n  print('世界')\n```",
  "```mermaid\nflowchart LR\nA[取样] --> B[分析] --> C[报告]\n```",
  "<script>document.title='执行脚本'</script>",
  '<img src="https://example.invalid/raw" onerror="document.title=1">',
  "![外部图片](https://example.invalid/pixel)",
].join("\n\n")

async function start(page: Page, api: MockApi, reply = "收到了。") {
  api.reply = reply
  const { requests, chats } = api
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await expectUpload(page)
  const initial = requests.filter((path) => /\.(js|mjs|bcmap|css|woff2?)$/.test(path))
  expect(
    initial.filter((path) => /\/(settings-dialog|settings-panel|model-manager|project-dialog|library|backup)-/.test(path)),
  ).toEqual([])
  expect(
    initial.filter((path) => /markdown-text|shiki|mermaid|katex|pdf|docx|mammoth|bcmap/i.test(path)),
  ).toEqual([])
  const box = page.getByRole("textbox", { name: "输入问题" })
  const send = page.getByRole("button", { name: "发送", exact: true })
  return { box, send, requests, chats }
}

async function openPicker(page: Page) {
  const menu = await openComposerMenu(page)
  const chosen = page.waitForEvent("filechooser")
  await menu.getByRole("menuitem", { name: /^上传(图片和)?文件/ }).click()
  return chosen
}

async function history(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("keyval-store")
    const values = await new Promise<unknown[]>((resolve, reject) => {
      request.onsuccess = () => {
        const db = request.result
        const all = db.transaction("keyval").objectStore("keyval").getAll()
        all.onsuccess = () => resolve(all.result)
        all.onerror = () => reject(all.error)
        db.close()
      }
      request.onerror = () => reject(request.error)
    })
    return values.join("\n")
  })
}

async function checkWidth(page: Page) {
  expect(
    await page
      .locator("html, .chat-viewport, [data-role], .chat-composer")
      .evaluateAll((nodes) => nodes.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className)),
  ).toEqual([])
}

async function addImage(page: Page, mode: "drop" | "paste", name: string, width = 3072, height = 1536) {
  await page.getByRole("textbox", { name: "输入问题" }).evaluate(
    async (el, params) => {
      const canvas = document.createElement("canvas")
      canvas.width = params.width
      canvas.height = params.height
      const context = canvas.getContext("2d")!
      context.fillStyle = "#127354"
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = "#fcffef"
      context.font = "120px sans-serif"
      context.fillText("世界", 48, 170)
      const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
      const transfer = new DataTransfer()
      transfer.items.add(new File([image!], params.name, { type: "image/png" }))
      const props = { bubbles: true, cancelable: true }
      if (params.mode === "drop") {
        el.dispatchEvent(new DragEvent("dragover", { ...props, dataTransfer: transfer }))
        el.dispatchEvent(new DragEvent("drop", { ...props, dataTransfer: transfer }))
      } else {
        el.dispatchEvent(new ClipboardEvent("paste", { ...props, clipboardData: transfer }))
      }
    },
    { mode, name, width, height },
  )
}

test("访客带草稿去控制台，收到登录片段后恢复一次草稿，添加附件并发送", async ({ page, api, baseURL }) => {
  const draft = "整理以下数据\n保留原始单位"
  await page.goto("/")
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill(draft)
  await box.press("Enter")
  await signInFromDialog(page)
  await expect(page).toHaveURL(site.loginUrl)
  await page.getByRole("link", { name: "用测试账号登录" }).click()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(page).toHaveURL(baseURL + "/")
  await expect(box).toHaveValue(draft)
  expect(await page.evaluate((base) => sessionStorage.getItem(`new-api-chat:${base}:draft`), site.apiBase)).toBeNull()
  expect(api.chats).toHaveLength(0)
  await (await openPicker(page)).setFiles({
    name: "实测.csv", mimeType: "text/csv", buffer: Buffer.from("株高(cm),样本数\n82,30"),
  })
  const sent = page.waitForRequest(site.apiBase + "/v1/responses")
  await page.getByRole("button", { name: "发送", exact: true }).click()
  await expect(page.getByText(api.reply)).toBeVisible()
  const request = await sent
  expect(request.headers().authorization).toBe("Bearer sk-browser-test")
  expect(request.postDataJSON()).toMatchObject({
    model: site.defaultModel,
    stream: true,
    input: [{ role: "user", content: expect.stringContaining(draft) }],
  })
  expect(api.chats[0]).toContain("82,30")
  expect(api.chats[0]).not.toContain("sk-browser-test")
  await expect.poll(() => history(page)).toContain("82,30")
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(box).toHaveValue("")
  expect(api.chats).toHaveLength(1)
})

test("附文档的提问失败后按回车重试，问题和附件都只发送一份", async ({ page, api }) => {
  const { box, send, chats } = await start(page, api)
  await page.route(site.apiBase + "/v1/responses", (route) => route.fulfill({
    status: 403, json: { error: { code: "insufficient_user_quota" } },
  }), { times: 1 })
  await (await openPicker(page)).setFiles({
    name: "数据.txt", mimeType: "text/plain", buffer: Buffer.from("试验组有三十份样本"),
  })
  await box.fill("提取样本数")
  await send.click()
  await expect(page.getByRole("alert")).toContainText("余额不足")
  await expect(box).toHaveValue("提取样本数")
  await box.press("Enter")
  await expect(page.getByText(api.reply)).toBeVisible()
  expect(chats).toHaveLength(1)
  expect(JSON.parse(chats[0]).input).toHaveLength(1)
  expect(chats[0].match(/提取样本数/g)).toHaveLength(1)
  expect(chats[0].match(/试验组有三十份样本/g)).toHaveLength(1)
  await expect(page.locator('[data-role="user"]')).toHaveCount(1)
})

test("实际 PDF 多页、Word 和代码在本机提取，历史记录只留正文", async ({ page, api }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { box, send, requests, chats } = await start(page, api)
  const chooser = await openPicker(page)
  await chooser.setFiles([
    {
      name: "小麦产量分析的完整报告.pdf",
      mimeType: "application/pdf",
      buffer: makePdf("winter-wheat-2025", "second-page-2026"),
    },
    {
      name: "样本.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: await makeWord("试验样本三十份"),
    },
    { name: "分析.py", mimeType: "", buffer: Buffer.from("print('单株产量')") },
  ])
  await expect(page.locator(".chat-composer .aui-composer-attachments .aui-attachment-root")).toHaveCount(3)
  await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(send).toBeEnabled()
  await expect(box).toBeFocused()
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath("documents.png"), animations: "disabled" })
  await box.fill("整理成表格")
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  await expect.poll(() => history(page)).toContain("winter-wheat-2025")
  const saved = await history(page)
  for (const text of ["second-page-2026", "试验样本三十份", "单株产量"]) expect(saved).toContain(text)
  expect(saved).not.toMatch(/%PDF-1.4|word\/document.xml|data:application/)
  expect(requests.some((path) => path.includes("pdf.worker"))).toBe(true)
  expect(requests.some((path) => path.includes("docx-"))).toBe(true)
  expect(chats).toHaveLength(1)
  for (const text of ["winter-wheat-2025", "second-page-2026", "试验样本三十份", "单株产量"])
    expect(chats[0]).toContain(text)
  await checkWidth(page)
})

test("手机可视高度缩小时，多附件和多行文字仍能在输入框里预览并发送", async ({ page, api }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { box, send } = await start(page, api)
  const picker = await openPicker(page)
  await picker.setFiles(Array.from({ length: 6 }, (_, index) => ({
    name: `样本${index}.txt`, mimeType: "text/plain", buffer: Buffer.from("试验样本"),
  })))
  const attachments = page.locator(".chat-composer .aui-composer-attachments")
  await expect(attachments.locator(".aui-attachment-root")).toHaveCount(6)
  await expect(send).toBeEnabled()
  await box.fill("多行输入\n".repeat(16))
  await page.setViewportSize({ width: 390, height: 320 })
  await expect(send).toBeInViewport({ ratio: 1 })
  await expect(box).toBeInViewport({ ratio: 1 })
  await expect(attachments).toBeInViewport()
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath("short-composer.png"), animations: "disabled" })
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  expect(api.chats[0]).toContain("样本5.txt")
})

test("手机软键盘遮住下半屏时，多图和长问题仍能看到输入区与发送键", async ({ page, api }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { box, send } = await start(page, api)
  for (let i = 0; i < 5; i++) await addImage(page, "paste", "截图" + i + ".png", 420, 240)
  const attachments = page.locator(".chat-composer .aui-composer-attachments")
  await expect(attachments.locator(".aui-attachment-root")).toHaveCount(5)
  await expect(send).toBeEnabled()
  await box.fill("逐张比较图片中的差异。\n".repeat(15))
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-bottom", "24px")
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: 320 })
    window.visualViewport!.dispatchEvent(new Event("resize"))
  })
  await expect(page.locator(".chat-shell")).toHaveCSS("height", "320px")
  for (const field of [box, send]) {
    await expect.poll(() => field.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(296)
  }
  const toolbar = page.getByRole("button", { name: "临时聊天" })
  const title = page.locator(".chat-empty h1")
  await expect.poll(() => title.evaluate(el => el.getBoundingClientRect().top))
    .toBeGreaterThanOrEqual(await toolbar.evaluate(el => el.getBoundingClientRect().bottom))
  expect(await attachments.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  expect(await attachments.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true)
  await attachments.getByRole("button", { name: "移除 截图4.png" }).click()
  await expect(attachments.locator(".aui-attachment-root")).toHaveCount(4)
  await checkWidth(page)
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  expect(api.chats[0].split("input_image")).toHaveLength(5)
})

test("没有嵌入 Unicode 对照表的中文 PDF 从本站按需加载映射", async ({ page, api }) => {
  const { send, requests, chats } = await start(page, api)
  await (
    await openPicker(page)
  ).setFiles({ name: "中文文献.pdf", mimeType: "application/pdf", buffer: makePdf("冬小麦试验", "取样三次") })
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  await expect.poll(() => history(page)).toContain("冬小麦试验")
  expect(await history(page)).toContain("取样三次")
  expect(requests.some((path) => path.endsWith(".bcmap"))).toBe(true)
  expect(chats[0]).toContain("冬小麦试验")
})

test("不支持图片的模型遇到扫描件和无效 Word 阻止发送，移除后恢复，超长文件发送前有提示", async ({ page, api }) => {
  const { box, send, chats } = await start(page, api)
  await page.locator("[data-model-picker] button").first().click()
  await page.getByRole("option", { name: /deepseek-chat/i }).click()
  await box.fill("保留这个问题")
  await (
    await openPicker(page)
  ).setFiles({ name: "扫描件.pdf", mimeType: "application/pdf", buffer: makePdf("") })
  await expect(page.getByRole("alert")).toContainText(emptyPdf)
  await expect(send).toBeDisabled()
  await box.press("Enter")
  expect(chats).toEqual([])
  await expect(box).toHaveValue("保留这个问题")
  await page.getByRole("button", { name: "移除 扫描件.pdf" }).click()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await (await openPicker(page)).setFiles({ name: "损坏.docx", mimeType: "", buffer: Buffer.from("bad-doc") })
  await expect(page.getByRole("alert")).toContainText("无法读取 Word")
  await page.getByRole("button", { name: "移除 损坏.docx" }).click()
  await (
    await openPicker(page)
  ).setFiles({
    name: "长文.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("稻".repeat(textLimit) + "多余内容"),
  })
  await expect(page.getByText(/已截取前 \d+(\.\d+)?%/)).toBeVisible()
  await expect(page.getByText(truncationNote, { exact: false })).toHaveCount(0)
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  await expect.poll(() => history(page)).toContain(truncationNote)
  expect((await history(page)).includes("多余内容")).toBe(false)
})

test("拖拽和粘贴图片按比例缩小，预览、移除和重开历史可用", async ({ page, api }, info) => {
  const { box, send, chats } = await start(page, api)
  await addImage(page, "drop", "试验图.png")
  await expect(page.locator(".chat-composer").getByRole("button", { name: "预览 试验图.png" })).toBeVisible()
  await expect(send).toBeEnabled()
  const thumbnail = page.locator('.aui-attachment-tile img[alt="试验图.png"]')
  await expect(thumbnail).toHaveCSS("width", "128px")
  await expect(thumbnail).toHaveCSS("height", "128px")
  await expect(page.getByRole("button", { name: "移除 试验图.png" })).toHaveCSS("width", "28px")
  await page.getByRole("button", { name: "预览 试验图.png" }).click()
  const preview = page.getByRole("dialog").getByRole("img")
  await expect(preview).toBeVisible()
  await expect
    .poll(() => preview.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]))
    .toEqual([2048, 1024])
  await page.getByRole("button", { name: "关闭预览" }).click()
  await addImage(page, "paste", "小图.png", 480, 240)
  await page.getByRole("button", { name: "预览 小图.png" }).click()
  await expect(preview).toBeVisible()
  await expect
    .poll(() => preview.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]))
    .toEqual([480, 240])
  await page.getByRole("button", { name: "关闭预览" }).click()
  await page.getByRole("button", { name: "移除 小图.png" }).click()
  await expect(page.locator(".aui-composer-attachments .aui-attachment-root")).toHaveCount(1)
  await box.fill("分析这张图片")
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  await expect.poll(async () => (await history(page)).includes("data:image/webp;base64,")).toBe(true)
  expect(chats[0].includes("image_url")).toBe(true)
  expect(chats[0].includes("data:image/webp;base64,")).toBe(true)
  await page.reload()
  await page.getByRole("navigation").getByText("分析这张图片").click()
  await expect(thumbnail).toHaveCSS("width", "128px")
  await expect(page.getByRole("button", { name: "移除 试验图.png" })).toHaveCount(0)
  const tile = page.getByRole("button", { name: "预览 试验图.png" })
  await tile.press("Enter")
  await expect(preview).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(preview).toBeHidden()
  await page.getByRole("button", { name: "预览 试验图.png" }).click()
  await expect(preview).toBeVisible()
  await page.screenshot({ path: info.outputPath("preview.png"), animations: "disabled" })
  await page.getByRole("button", { name: "关闭预览" }).click()
  await page.locator('[data-role="user"]').hover()
  await page.getByRole("button", { name: "编辑", exact: true }).click()
  await expect(page.getByRole("button", { name: "预览 试验图.png" })).toBeVisible()
  await page.getByRole("button", { name: "移除 试验图.png" }).click()
  await page.getByRole("textbox", { name: "编辑问题" }).fill("改为纯文字")
  await page.getByRole("button", { name: "重新发送" }).click()
  await expect(page.locator('[data-role="user"]')).toContainText("改为纯文字")
  await expect(page.getByRole("button", { name: "预览 试验图.png" })).toHaveCount(0)
  await expect.poll(() => chats.length).toBe(2)
  expect(chats[1]).not.toContain("image_url")
})

test("切换到纯文本模型限制图片，仍可选择文件，切回可继续发送", async ({ page, api }) => {
  const { box, send, chats } = await start(page, api)
  const first = await openPicker(page)
  expect(await first.element().getAttribute("accept")).toContain("image/png")
  await first.setFiles([])
  await addImage(page, "paste", "种子.png", 240, 120)
  await expect(send).toBeEnabled()
  await page.locator("[data-model-picker] button").first().click()
  await page.getByRole("option", { name: /deepseek-chat/i }).click()
  await expect(page.getByRole("alert")).toContainText("当前模型不支持图片")
  await expect(send).toBeDisabled()
  await box.fill("保留图片和文字")
  await box.press("Enter")
  expect(chats).toHaveLength(0)
  const files = await openPicker(page)
  const accept = await files.element().getAttribute("accept")
  expect(accept).toContain(".docx")
  expect(accept).not.toContain("image/")
  await files.setFiles([])
  await page.locator("[data-model-picker] button").first().click()
  await page.getByRole("option", { name: /gpt-6.3-astra/i }).click()
  await expect(send).toBeEnabled()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
})

test("纯文本模型粘贴图片有说明，CSV 文件正常发送", async ({ page, api }) => {
  const { send, chats } = await start(page, api)
  await page.locator("[data-model-picker] button").first().click()
  await page.getByRole("option", { name: /deepseek-chat/i }).click()
  await addImage(page, "paste", "图片.png", 64, 64)
  await expect(page.getByRole("alert")).toContainText("当前模型不支持图片")
  await expect(page.locator(".aui-attachment-root")).toHaveCount(0)
  await (
    await openPicker(page)
  ).setFiles({ name: "数据.csv", mimeType: "text/csv", buffer: Buffer.from("品种,株高\n农大,72") })
  await expect(send).toBeEnabled()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await send.click()
  await expect(page.getByText("收到了。")).toBeVisible()
  expect(chats[0]).toContain("农大,72")
})

test("首次加载 Markdown 失败时回复仍显示原文", async ({ page, api }) => {
  const { box } = await start(page, api, "**测试原文**")
  await page.route("**/assets/markdown-text-*.js", route => route.abort())
  await box.fill("测试离线渲染")
  const failed = page.waitForEvent("requestfailed", req => /markdown-text-.*\.js$/.test(req.url()))
  await box.press("Enter")
  await failed
  await expect(page.locator('[data-role="assistant"]')).toContainText("**测试原文**")
})

test("生产构建首次进入不加载解析库，按需显示四种公式、代码和图表并拦截脚本", async ({
  page,
  api,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { box, send, requests } = await start(page, api, example)
  await box.fill("试验结果")
  await send.click()
  await expect(page.locator(".katex")).toHaveCount(4)
  await expect(page.locator(".katex-display")).toHaveCount(2)
  await expect(page.locator(".shiki")).toContainText("世界")
  const diagram = page.getByRole("img", { name: "Mermaid 图表" })
  await expect(diagram).toBeVisible()
  await expect.poll(() => diagram.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(1)
  await expect(page).toHaveTitle("NewChat-ui")
  await expect(page.locator(".aui-md script, .aui-md [onerror]")).toHaveCount(0)
  expect(requests.some(path => /\/markdown-text-.*\.js$/.test(path))).toBe(true)
  for (const part of ["markdown-text.math", "mermaid-diagram", "shiki-highlighter"]) {
    expect(requests.some((path) => path.includes(part))).toBe(true)
  }
  expect(requests.some((path) => /\/(pdf|docx)-/.test(path))).toBe(false)
  await checkWidth(page)
  await page.mouse.move(1, 1)
  await page.screenshot({ path: info.outputPath("content-mobile.png"), animations: "disabled" })
  await page.setViewportSize({ width: 1280, height: 940 })
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath("content.png"), animations: "disabled" })
})

test("手机深色模式的长公式、代码、表格和文件名不撑宽页面", async ({ page, api }, info) => {
  const long = "m".repeat(110)
  const formula = "x+y+".repeat(20) + "z"
  const body = [
    `行内 $${long}$ 公式。`,
    `$$${formula}$$`,
    `| 指标 | ${long} | 第一组 | 第二组 | 第三组 | 第四组 |\n|---|---|---|---|---|---|\n|样本|${long}|1|2|3|4|`,
    `\`\`\`js\nconst label = '${long}'\n\`\`\``,
    `![${long}](https://${long.slice(0, 54)}.example.invalid/img)`,
  ].join("\n\n")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: "dark" })
  const { box, send } = await start(page, api, body)
  await (
    await openPicker(page)
  ).setFiles({ name: `${long}.txt`, mimeType: "text/plain", buffer: Buffer.from("田间记录") })
  await expect(send).toBeEnabled()
  await checkWidth(page)
  await box.fill("整理数据")
  await send.click()
  await expect(page.locator(".katex")).toHaveCount(2)
  await expect(page.locator(".shiki")).toContainText("label")
  const table = page.locator(".aui-md-table-wrapper")
  const code = page.locator(".aui-md pre.shiki")
  for (const block of [table, code]) {
    await expect(block).toHaveCSS("overflow-x", "auto")
    expect(await block.evaluate(el => { el.scrollLeft = 60; return el.scrollLeft })).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0)
    if (block === table) expect(await code.evaluate(el => el.scrollLeft)).toBe(0)
    await block.evaluate(el => { el.scrollLeft = 0 })
  }
  await page.mouse.move(1, 1)
  await page.locator(".chat-viewport").evaluate((el) => (el.scrollTop = 0))
  await page.screenshot({ path: info.outputPath("narrow-dark.png"), animations: "disabled" })
  await checkWidth(page)
})

test("行内长公式留在文字流里，后面的标点不另起一行", async ({ page, api }) => {
  const formula = "Y = \\beta_0 + \\beta_1 N + \\beta_2 P + \\beta_3 K + \\beta_4 N^2 + \\beta_5 P^2 + \\beta_6 K^2 + \\beta_7 NP + \\beta_8 NK + \\beta_9 PK"
  await page.setViewportSize({ width: 390, height: 844 })
  const { box, send } = await start(page, api, `产量模型为 $${formula}$，其中 N、P、K 是施用量。`)
  await box.fill("公式")
  await send.click()
  await expect(page.locator(".katex")).toHaveCount(1)
  const result = await page.locator(".aui-md p").first().evaluate(paragraph => {
    const after = paragraph.querySelector(".katex")!.nextSibling as Text
    const comma = document.createRange()
    comma.setStart(after, 0)
    comma.setEnd(after, 1)
    return {
      text: after.data.slice(0, 1),
      startsLine: comma.getBoundingClientRect().left - paragraph.getBoundingClientRect().left < 2,
      display: getComputedStyle(paragraph.querySelector(".katex")!).display,
    }
  })
  expect(result).toEqual({ text: "，", startsLine: false, display: "inline" })
  await checkWidth(page)
})

test("窄屏上三个附件排成一行，输入框只有文字区一个滚动区且不超过三分之一屏", async ({ page, api }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const { box } = await start(page, api, "收到了。")
  await (await openPicker(page)).setFiles([
    { name: "记录一.txt", mimeType: "text/plain", buffer: Buffer.from("一") },
    { name: "记录二.txt", mimeType: "text/plain", buffer: Buffer.from("二") },
    { name: "杨凌示范区小麦品种区域试验总结报告.txt", mimeType: "text/plain", buffer: Buffer.from("三") },
  ])
  const tiles = page.locator(".aui-composer-attachments .aui-attachment-root")
  await expect(tiles).toHaveCount(3)
  await box.fill(Array.from({ length: 8 }, (_, line) => `第 ${line + 1} 行：请结合附件说明各处理之间的差异。`).join("\n"))
  const tops = await tiles.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)))
  expect(new Set(tops).size).toBe(1)
  const composer = page.locator(".chat-composer")
  expect((await composer.boundingBox())!.height).toBeLessThanOrEqual(800 / 3)
  expect(await composer.evaluate(root => [...root.querySelectorAll("*")].filter(node =>
    node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)).map(node => node.tagName))).toEqual(["TEXTAREA"])
  await checkWidth(page)
})
