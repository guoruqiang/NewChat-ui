import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { openComposerMenu, selectCategory } from "./controls"
import { makePdf } from "./fixtures"
import { home, reply, site, test, waitForSavedReply } from "./mock-api"

const paper = (name: string, ...pages: string[]) => ({ name, mimeType: "application/pdf", buffer: makePdf(...pages) })

function scan() {
  // 每页嵌入一幅像素图片，替换等长的文字绘制指令，保持 PDF 对象偏移和流长度不变。
  const file = paper("扫描文献.pdf", ...Array(3).fill("a".repeat(100)))
  const image = "q 400 0 0 550 60 90 cm BI /W 2 /H 2 /CS /G /BPC 8 ID abcd EI Q"
  file.buffer = Buffer.from(file.buffer.toString().replace(/BT .+ ET/g, part => image.padEnd(part.length)))
  return file
}

async function start(page: Page, config = {}) {
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, ...config } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
}

async function upload(page: Page, ...files: ReturnType<typeof paper>[]) {
  const choose = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: /上传.*文件/ }).click()
  await (await choose).setFiles(files)
  await expect(page.locator(".chat-composer .aui-attachment-root")).toHaveCount(files.length)
  await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
}

async function send(page: Page, question: string) {
  await page.getByRole("textbox", { name: "输入问题" }).fill(question)
  await page.getByRole("button", { name: "发送", exact: true }).click()
  await expect(page.getByText(reply).last()).toBeVisible()
}

async function settings(page: Page, category: "模型" | "数据") {
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  return selectCategory(page, category)
}

async function edit(page: Page) {
  const dialog = await settings(page, "模型")
  await dialog.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  return dialog.getByRole("region", { name: "编辑模型" })
}

async function save(page: Page) {
  await page.getByRole("button", { name: "保存模型" }).click()
  await expect(page.getByRole("region", { name: "模型列表" })).toBeVisible()
  await page.getByRole("dialog", { name: "设置", exact: true }).getByRole("button", { name: "关闭" }).click()
}

test("每个模型独立设置 PDF 直读，两种接口都能选择，手动关闭优先于站点初值", async ({ page }, info) => {
  await start(page, { pdfModels: [site.defaultModel] })
  const editor = await edit(page)
  const pdf = editor.getByRole("switch", { name: "直接读取 PDF" })
  await expect(pdf).toBeChecked()
  await editor.getByLabel("对话接口").selectOption("chat")
  await expect(pdf).toBeEnabled()
  await pdf.click()
  await page.screenshot({ path: info.outputPath("pdf-model.png"), animations: "disabled" })
  await save(page)
  await page.reload()
  await edit(page)
  await expect(pdf).not.toBeChecked()
})

test("资料库按上传和生成筛选，切回全部可见两类文件", async ({ page }) => {
  await start(page)
  await upload(page, paper("我上传的论文.pdf", "body"))
  await send(page, "阅读原文")
  const result = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  const outputs = [
    [{ type: "function_call", name: "generate_image", call_id: "draw", arguments: JSON.stringify({ prompt: "画一张图" }) }],
    [{ type: "message", content: [{ type: "output_text", text: "图片已生成" }] }],
  ]
  await page.route(site.apiBase + "/v1/images/generations", route =>
    route.fulfill({ json: { data: [{ b64_json: result }] } }))
  await page.route(site.apiBase + "/v1/responses", route => route.fulfill({ json: { output: outputs.shift() } }))
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  await page.getByRole("textbox", { name: "输入问题" }).fill("画一张图")
  await page.getByRole("button", { name: "发送", exact: true }).click()
  await expect(page.getByRole("button", { name: "下载图片" })).toBeVisible()
  await waitForSavedReply(page, "图片已生成")
  await page.reload()
  await page.getByRole("button", { name: "资料库", exact: true }).click()
  const library = page.getByRole("dialog", { name: "资料库" })
  const rows = library.locator("summary")
  await expect(rows).toHaveCount(2)
  await library.getByRole("button", { name: "生成", exact: true }).click()
  await expect(rows).toHaveText(["生成的图像"])
  await library.getByRole("button", { name: "上传", exact: true }).click()
  await expect(rows).toHaveText(["我上传的论文.pdf"])
  await library.getByRole("button", { name: "全部", exact: true }).click()
  await expect(rows).toHaveCount(2)
})

test("超过大小、页数各有提示，协议接入前同一问题的三篇文献均按各自文件名和文字发送", async ({ page, api }, info) => {
  await start(page, { pdfModels: [site.defaultModel], maxPdfMB: 0.002, maxPdfPages: 1 })
  await upload(page, paper("短文.pdf", "short body"), paper("大文.pdf", "large body" + " ".repeat(2048)),
    paper("多页.pdf", "first page", "second page"))
  await expect(page.getByText("超过 0.002 MB，改用提取的文字")).toBeVisible()
  await expect(page.getByText("超过 1 页，改用提取的文字")).toBeVisible()
  await page.screenshot({ path: info.outputPath("pdf-limits.png"), animations: "disabled" })
  await send(page, "比较三篇论文")
  const body = JSON.parse(api.chats[0]).input[0].content
  for (const name of ["短文.pdf", "大文.pdf", "多页.pdf", "short body", "large body", "first page", "second page"]) {
    expect(body).toContain(name)
  }
  expect(api.chats[0]).not.toMatch(/file_data|input_file|data:application|fallback|fileId/)
  await page.reload()
  await page.getByRole("navigation").getByText("比较三篇论文").click()
  await expect(page.getByText("超过 1 页，改用提取的文字")).toBeVisible()
})

test("兼容接口接入前只发送提取的文字，不泄露文件块和备用字段", async ({ page }) => {
  await start(page, { pdfModels: [site.defaultModel] })
  const editor = await edit(page)
  await editor.getByLabel("对话接口").selectOption("chat")
  await save(page)
  const requests: string[] = []
  await page.route(site.apiBase + "/v1/chat/completions", route => {
    requests.push(route.request().postData()!)
    return route.fulfill({ json: { choices: [{ message: { content: reply }, finish_reason: "stop" }] } })
  })
  await upload(page, paper("待阅读.pdf", "only text"))
  await send(page, "概括论文")
  expect(requests).toHaveLength(1)
  expect(JSON.parse(requests[0]).messages[0].content).toBe('概括论文\n<attachment name="待阅读.pdf">\nonly text\n</attachment>')
  expect(requests[0]).not.toMatch(/file_data|fallback|base64|fileId/)
})

test("无文字层的 PDF 只发送允许的前两页，按 1600 像素渲染，备份和资料库保留整组页面", async ({ page, api }, info) => {
  await start(page, { maxScanPages: 2 })
  await upload(page, scan())
  const notice = "这是扫描件，将按图片识别前 2 页"
  await expect(page.getByText(notice)).toBeVisible()
  await page.screenshot({ path: info.outputPath("scan-preview.png"), animations: "disabled" })
  await send(page, "识别扫描页面")
  const content: { type: string; image_url?: string; text?: string }[] = JSON.parse(api.chats[0]).input[0].content
  expect(content.map(p => p.text).join("")).toContain("扫描文献.pdf")
  const images = content.filter(p => p.type === "input_image")
  expect(images).toHaveLength(2)
  expect(JSON.parse(api.chats[0]).tools).not.toContainEqual(expect.objectContaining({ name: "edit_image" }))
  for (const { image_url } of images) {
    expect(image_url).toMatch(/^data:image\/(jpeg|webp|png);base64,/)
    expect(await page.evaluate(async src => {
      const img = new Image()
      img.src = src!
      await img.decode()
      return Math.max(img.width, img.height)
    }, image_url)).toBe(1600)
  }
  const data = await settings(page, "数据")
  const download = page.waitForEvent("download")
  await data.getByRole("button", { name: "导出全部对话" }).click()
  const backup = JSON.parse(await text(await (await download).createReadStream()))
  expect(backup.conversations[0].messages[0].message.attachments[0].content).toHaveLength(2)
  expect(backup.originals).toBeUndefined()
  const records = await page.evaluate(async () => {
    const open = indexedDB.open("keyval-store")
    return new Promise<string[]>((resolve, reject) => {
      open.onsuccess = () => {
        const all = open.result.transaction("keyval").objectStore("keyval").getAll()
        all.onsuccess = () => {
          resolve(all.result.filter(value => typeof value === "string" && value.includes('"messages":')))
          open.result.close()
        }
        all.onerror = () => reject(all.error)
      }
    })
  })
  expect(records.join("")).toContain('"scanPages":2')
  expect(records.join("")).not.toContain("base64")
  await page.reload()
  await page.getByRole("button", { name: "资料库", exact: true }).click()
  const library = page.getByRole("dialog", { name: "资料库" })
  await expect(library.locator("summary")).toHaveCount(1)
  await library.getByRole("button", { name: "生成", exact: true }).click()
  await expect(library.getByText("没有匹配的资料")).toBeVisible()
  await library.getByRole("button", { name: "上传", exact: true }).click()
  await expect(library.getByText("扫描件 · 前 2 页")).toBeVisible()
  await page.screenshot({ path: info.outputPath("scan-library.png"), animations: "disabled" })
  await library.getByRole("button", { name: "添加到对话 扫描文献.pdf" }).click()
  await expect(page.getByText(notice)).toBeVisible()
  await send(page, "复用资料库扫描件")
  expect(JSON.parse(api.chats[1]).input[0].content.slice(-2)).toEqual(images)
  expect(JSON.parse(api.chats[1]).tools).not.toContainEqual(expect.objectContaining({ name: "edit_image" }))
})

test("扫描件压缩后的页面大小计入单次提问上限", async ({ page, api }) => {
  await start(page, { maxQuestionMB: 0.004 })
  const scanned = scan()
  expect(scanned.buffer.length).toBeLessThan(4096)
  const chosen = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: /上传.*文件/ }).click()
  await (await chosen).setFiles(scanned)
  await expect(page.getByRole("alert")).toContainText("单次提问的附件合计上限")
  expect(api.chats).toHaveLength(0)
})

test("不支持图片时扫描件提示改传图片，PDF 直读默认关闭", async ({ page, api }) => {
  await start(page)
  const editor = await edit(page)
  await expect(editor.getByRole("switch", { name: "直接读取 PDF" })).not.toBeChecked()
  await editor.getByRole("switch", { name: /多模态/ }).click()
  await save(page)
  await upload(page, scan())
  await expect(page.getByRole("alert")).toContainText("如果是扫描版 PDF，请把页面转成图片后上传")
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled()
  expect(api.chats).toHaveLength(0)
})

test("黑白扫描 PDF 按需从本站加载 CCITT 解码器", async ({ page, api }) => {
  const resources: string[] = []
  page.on("request", req => { if (req.url().includes("jbig2-")) resources.push(req.url()) })
  await start(page)
  expect(resources).toHaveLength(0)
  // 32 × 32 的黑白矩形经 CCITT Group 4 压缩。
  const pixels = "26a0d5fffce33ffffffffff1ffffff80080080"
  const image = "q 400 0 0 400 60 90 cm BI /W 32 /H 32 /CS /G /BPC 1 /F [/AHx /CCF] " +
    "/DP [null << /K -1 /Columns 32 /Rows 32 >>] ID " + pixels + "> EI Q"
  const file = paper("黑白扫描.pdf", "a".repeat(200))
  file.buffer = Buffer.from(file.buffer.toString().replace(/BT .+ ET/, part => image.padEnd(part.length)))
  await upload(page, file)
  await expect(page.getByText("这是扫描件，将按图片识别前 1 页")).toBeVisible()
  expect(resources).toHaveLength(1)
  expect(new URL(resources[0]).origin).toEqual(new URL(page.url()).origin)
  await send(page, "识别黑白扫描件")
  expect(api.chats[0]).toMatch(/data:image\/(jpeg|webp|png);base64,/)
})

test("长文献在输入框、刷新后的消息和再次引用时都标注截取比例", async ({ page, api }, info) => {
  await start(page)
  const name = "长文.txt"
  await upload(page, { name, mimeType: "text/plain", buffer: Buffer.from("🌾".repeat(120000)) })
  const ratio = page.locator(".aui-attachment-root").getByText("已截取前 50%")
  await expect(ratio).toBeVisible()
  await send(page, "比较样本")
  expect(api.chats[0].split("🌾").length - 1).toBe(60000)
  await page.reload()
  await page.getByRole("navigation").getByText("比较样本").click()
  await expect(ratio).toBeVisible()
  await page.screenshot({ path: info.outputPath("ratio.png"), animations: "disabled" })
  await page.getByRole("button", { name: "新对话" }).click()
  await page.getByRole("button", { name: "资料库", exact: true }).click()
  await page.getByRole("button", { name: "添加到对话 " + name }).click()
  await expect(ratio).toBeVisible()
})
