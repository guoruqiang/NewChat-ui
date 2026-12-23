import { buffer, text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { openComposerMenu, selectCategory } from "./controls"
import { home, loginLink, reply, site, test } from "./mock-api"
import { makePdf } from "./fixtures"

const sample = { name: "试验.txt", mimeType: "text/plain", buffer: Buffer.from("一份小麦试验记录") }
const file = (name: string, size: number) => ({ name, mimeType: "text/plain", buffer: Buffer.alloc(size, name.charCodeAt(0)) })
const kb = 1 / 1024

async function start(page: Page, config = {}) {
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, ...config } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
}

async function upload(page: Page, ...files: typeof sample[]) {
  const chosen = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "上传图片和文件" }).click()
  await (await chosen).setFiles(files)
}

async function send(page: Page, question: string) {
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill(question)
  await page.getByRole("button", { name: "发送", exact: true }).click()
  await expect(page.getByText(reply).last()).toBeVisible()
}

async function library(page: Page) {
  await page.getByRole("button", { name: "资料库", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "资料库" })
  await expect(dialog).toContainText("原件已用")
  return dialog
}

async function settings(page: Page) {
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  return selectCategory(page, "数据")
}

async function download(page: Page, name: string) {
  const next = page.waitForEvent("download")
  await page.getByRole("button", { name: "下载原件 " + name }).click()
  const result = await next
  expect(result.suggestedFilename()).toBe(name)
  return buffer(await result.createReadStream())
}

async function backup(page: Page) {
  const next = page.waitForEvent("download")
  await page.getByRole("button", { name: "导出全部对话" }).click()
  return text(await (await next).createReadStream())
}

async function restore(page: Page, json: string) {
  await page.getByLabel("选择对话备份").setInputFiles({
    name: "备份.json", mimeType: "application/json", buffer: Buffer.from(json),
  })
}

async function stored(page: Page) {
  return page.evaluate(async () => {
    function read<T>(req: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    const store = db.transaction("keyval").objectStore("keyval")
    const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())])
    db.close()
    return {
      blobs: values.filter(value => value instanceof Blob).map(blob => blob.size),
      entries: values.filter((_, i) => String(keys[i]).endsWith(":files")).flat(),
      messages: values.filter((_, i) => String(keys[i]).includes(":messages:")).map(value => JSON.parse(value)),
    }
  })
}

async function deleteThread(page: Page) {
  await page.getByRole("navigation").getByRole("button", { name: "更多操作" }).click()
  await page.getByRole("menuitem", { name: "删除" }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
}

test("PDF 原件刷新后字节一致，拒绝持久化仍可下载，删除对话清理最后一份引用", async ({ page, api }, info) => {
  await page.addInitScript(() => {
    navigator.storage.persist = async () => {
      sessionStorage.setItem("申请次数", String(Number(sessionStorage.getItem("申请次数")) + 1))
      throw new Error("拒绝保存")
    }
    navigator.storage.estimate = async () => ({ quota: 8 * 1024 * 1024, usage: 1024 * 1024 })
  })
  await start(page)
  expect(api.requests.some(path => /\/(files|library)-/.test(path))).toBe(false)
  const pdf = { name: "文献.pdf", mimeType: "application/pdf", buffer: makePdf("paper body", "second page") }
  await upload(page, pdf, { ...pdf, name: "另一份.pdf" })
  await expect(page.locator(".aui-attachment-root")).toHaveCount(2)
  await send(page, "阅读论文")
  await expect.poll(async () => (await stored(page)).entries[0]?.threads?.length).toBe(1)
  const { entries, blobs, messages } = await stored(page)
  expect(blobs).toEqual([pdf.buffer.length])
  expect(entries[0]).toMatchObject({ type: pdf.mimeType, size: pdf.buffer.length, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect(messages[0].messages[0].message.attachments.map((item: { fileId: string }) => item.fileId)).toEqual([entries[0].id, entries[0].id])
  expect(api.chats[0]).toContain("paper body")
  expect(api.chats[0]).not.toMatch(/fileId|%PDF|sha256/)
  expect(await page.evaluate(() => sessionStorage.getItem("申请次数"))).toBe("1")
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("文献.pdf")
  await page.reload()
  const dialog = await library(page)
  await expect(dialog).toContainText("浏览器可用约 7 MB")
  await expect(dialog).toContainText("对话「阅读论文」")
  await expect(dialog.locator("summary")).toHaveCount(1)
  await page.screenshot({ path: info.outputPath("library.png") })
  expect(await download(page, entries[0].name)).toEqual(pdf.buffer)
  await dialog.getByRole("button", { name: "关闭" }).click()
  await page.getByRole("navigation").getByText("阅读论文").click()
  await upload(page, pdf, sample)
  await expect.poll(async () => (await stored(page)).blobs.length).toBe(2)
  await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
  await deleteThread(page)
  await expect.poll(async () => (await stored(page)).blobs).toEqual([])
})

test("只聊天不上传文件也申请持久化，临时聊天不申请", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.storage.persist = async () => {
      sessionStorage.setItem("申请次数", String(Number(sessionStorage.getItem("申请次数")) + 1))
      return true
    }
  })
  const requests = () => page.evaluate(() => sessionStorage.getItem("申请次数"))
  await start(page)
  await page.getByRole("button", { name: "临时聊天", exact: true }).click()
  await send(page, "不保存的问题")
  expect(await requests()).toBeNull()
  await page.getByRole("button", { name: "退出临时聊天", exact: true }).click()
  await send(page, "只聊天")
  await expect.poll(requests).toBe("1")
  await send(page, "再问一句")
  expect(await requests()).toBe("1")
})

test("项目与对话共用原件，删除对话后项目仍能下载，删除项目才释放", async ({ page }) => {
  await start(page)
  await upload(page, sample)
  await send(page, "阅读样本")
  await page.getByRole("button", { name: "新建项目" }).click()
  await page.getByLabel("项目名称").fill("文献阅读")
  await page.getByLabel("添加项目文件").setInputFiles({ ...sample, name: "副本.txt" })
  await expect(page.getByText(/副本.txt/)).toBeVisible()
  await page.getByRole("button", { name: "创建项目" }).click()
  await expect(page.getByRole("heading", { name: "文献阅读" })).toBeVisible()
  const dialog = await library(page)
  await expect(dialog).toContainText("项目「文献阅读」")
  await expect(dialog).toContainText("对话「阅读样本」")
  expect((await stored(page)).blobs).toHaveLength(1)
  await dialog.getByRole("button", { name: "关闭" }).click()
  const data = await settings(page)
  await data.getByRole("checkbox", { name: "包含原始文件" }).check()
  const copy = JSON.parse(await backup(page))
  expect(copy.originals).toHaveLength(1)
  expect(copy.projects[0].files[0].fileId).toBe(copy.originals[0].id)
  await data.getByRole("button", { name: "关闭", exact: true }).click()
  await page.getByRole("button", { name: "新对话" }).click()
  await deleteThread(page)
  await expect.poll(async () => (await stored(page)).entries[0].threads).toEqual([])
  await library(page)
  expect(await download(page, sample.name)).toEqual(sample.buffer)
  await dialog.getByRole("button", { name: "关闭" }).click()
  await page.getByRole("button", { name: "设置项目 文献阅读" }).click()
  await page.getByRole("button", { name: "删除项目" }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
  await expect.poll(async () => (await stored(page)).blobs).toEqual([])
  await settings(page)
  await restore(page, JSON.stringify(copy))
  await expect(page.getByText(/已导入 1 条对话/)).toBeVisible()
  const restored = (await stored(page)).entries[0]
  expect(restored.projects).toHaveLength(1)
  expect(restored.threads).toHaveLength(1)
  expect(restored.id).not.toBe(copy.originals[0].id)
})

test("单文件超限在解析前拦截，聊天和项目提示当前大小与 app 链接", async ({ page }) => {
  await start(page, { maxFileMB: 1, appUrl: "/app" })
  const big = { ...file("large.pdf", 2 * 1024 * 1024), mimeType: "application/pdf" }
  await upload(page, big)
  await expect(page.getByRole("alert")).toContainText("单个文件上限为 1 MB，当前文件大小为 2 MB")
  await expect(page.getByRole("link", { name: "大文件请使用 app" })).toHaveAttribute("href", /\/app$/)
  await expect(page.locator(".aui-attachment-root")).toHaveCount(0)
  await page.getByRole("button", { name: "新建项目" }).click()
  await page.getByLabel("添加项目文件").setInputFiles(big)
  const project = page.getByRole("dialog", { name: "新建项目" })
  await expect(project.getByRole("alert")).toContainText("单个文件上限")
  await expect(project.getByRole("link")).toBeVisible()
  expect((await stored(page)).blobs).toEqual([])
})

test("超限提示写明文件名，切换对话或改选文件后不再残留", async ({ page }) => {
  await start(page, { maxFileMB: 1 })
  const big = { ...file("整本扫描教材.pdf", 2 * 1024 * 1024), mimeType: "application/pdf" }
  const alert = page.getByRole("alert")
  await upload(page, big)
  await expect(alert).toContainText("整本扫描教材.pdf：单个文件上限为 1 MB，当前文件大小为 2 MB")
  // 切到新对话后再加入合规文件，提示不能再指向已被拒绝的文件。
  await page.getByRole("button", { name: "新对话" }).click()
  await expect(alert).toHaveCount(0)
  await upload(page, file("节选.txt", 600))
  await expect(page.locator(".aui-attachment-root")).toHaveCount(1)
  await expect(alert).toHaveCount(0)
  // 同一对话里先超限、再选合规文件，新文件加入后旧提示也要清除。
  await upload(page, big)
  await expect(alert).toContainText("整本扫描教材.pdf：")
  await upload(page, file("第二份节选.txt", 600))
  await expect(page.locator(".aui-attachment-root")).toHaveCount(2)
  await expect(alert).toHaveCount(0)
  await send(page, "只发送两份节选")
  // 一次多选里混有超限文件，同批其他文件加入后仍要保留提示。
  await upload(page, file("同批甲.txt", 600), big, file("同批乙.txt", 600))
  await expect(page.locator(".aui-attachment-root").filter({ hasText: "同批" })).toHaveCount(2)
  await expect(alert).toContainText("整本扫描教材.pdf：单个文件上限")
  // 同批另一份文件没有文字时，两条提示都保留。等处理全部结束后再核对。
  await page.getByRole("button", { name: "新对话" }).click()
  await upload(page, { name: "空白.txt", mimeType: "text/plain", buffer: Buffer.alloc(600, 0x0c) }, big)
  await expect(alert).toContainText("空白.txt  没有提取到文字")
  await expect(page.locator(".aui-attachment-root")).toHaveCount(1)
  await expect(alert).toContainText("整本扫描教材.pdf：单个文件上限")
})

test("并行多选按本次提问的原始大小合计，未配置 app 时隐藏链接", async ({ page }) => {
  await start(page, { maxQuestionMB: kb })
  await upload(page, file("a.txt", 600), file("b.txt", 600))
  await expect(page.getByRole("alert")).toContainText(/单次提问.*已添加 600 B/)
  await expect(page.getByRole("link", { name: "大文件请使用 app" })).toHaveCount(0)
  await expect(page.locator(".aui-attachment-root")).toHaveCount(1)
  await send(page, "仅发送一份")
  expect((await stored(page)).blobs).toEqual([600])
})

test("账号上限按原件去重，取消草稿释放容量，账号之间互相隔离", async ({ page }) => {
  await start(page, { maxStorageMB: kb })
  const first = file("a.txt", 900)
  await upload(page, first)
  await expect.poll(async () => (await stored(page)).blobs).toEqual([900])
  await upload(page, file("b.txt", 200))
  await expect(page.getByRole("alert")).toContainText(/本账号原件存储上限.*已用 900 B/)
  await expect(page.locator(".aui-attachment-root")).toHaveCount(1)
  await page.getByRole("button", { name: "移除 a.txt" }).click()
  await expect.poll(async () => (await stored(page)).blobs).toEqual([])
  await upload(page, first, first)
  await expect(page.locator(".aui-attachment-root")).toHaveCount(2)
  await send(page, "账号一")
  await page.goto("/?new=1" + loginLink("sk-files-other").slice(1))
  await expect(await library(page)).toContainText("暂无本机资料")
  expect((await stored(page)).blobs).toEqual([900])
})

test("原件索引写入失败回滚整个事务，已保存的对话和原件完好", async ({ page }) => {
  await start(page)
  await upload(page, sample)
  await send(page, "保留已有内容")
  await expect.poll(async () => (await stored(page)).messages[0]?.messages.length).toBe(2)
  const before = await stored(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (String(key).endsWith(":files")) throw new DOMException("模拟配额耗尽", "QuotaExceededError")
      return put.call(this, value, key)
    }
  })
  await upload(page, file("b.txt", 512))
  await expect(page.getByRole("alert")).toContainText("浏览器存储配额")
  expect(await stored(page)).toEqual(before)
  await page.reload()
  await library(page)
  expect(await download(page, sample.name)).toEqual(sample.buffer)
})

test("临时附件不落盘，清空时中止正在读取的普通附件，不会重新写回", async ({ page }) => {
  await start(page)
  await page.getByRole("button", { name: "临时聊天", exact: true }).click()
  await expect(page.getByRole("heading", { name: "临时聊天" })).toBeVisible()
  await upload(page, sample)
  await send(page, "临时阅读")
  expect((await stored(page)).blobs).toEqual([])
  await page.getByRole("button", { name: "退出临时聊天" }).click()
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      await new Promise<void>(resolve => window.addEventListener("继续读取", () => resolve(), { once: true }))
      return read.call(this)
    }
  })
  await upload(page, sample)
  await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(1)
  const data = await settings(page)
  await data.getByRole("button", { name: "清空本机对话记录" }).click()
  await page.getByRole("button", { name: "确认清空" }).click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("继续读取")))
  await expect(page.locator(".aui-attachment-root")).toHaveCount(0)
  await expect(await library(page)).toContainText("暂无本机资料")
  expect((await stored(page)).blobs).toEqual([])
})

test("未发送时刷新仍可下载，缺少存储管理接口时只显示原件用量", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "storage", { value: undefined }))
  await start(page)
  await upload(page, sample)
  await expect.poll(async () => (await stored(page)).blobs).toEqual([sample.buffer.length])
  await page.reload()
  const dialog = await library(page)
  await expect(dialog).not.toContainText("浏览器可用")
  expect(await download(page, sample.name)).toEqual(sample.buffer)
})

test("截断后的文档可复用，下载保留完整内容，篡改原件的备份不会追加任何记录", async ({ page, api }) => {
  await start(page)
  const long = { ...sample, buffer: Buffer.from("A".repeat(site.maxDocumentChars) + "原件结尾") }
  await upload(page, long)
  await expect(page.getByText(/已截取前 \d+(\.\d+)?%/)).toBeVisible()
  await send(page, "第一条")
  expect(api.chats[0]).not.toContain("原件结尾")
  await page.getByRole("button", { name: "新对话" }).click()
  const dialog = await library(page)
  expect((await download(page, long.name)).equals(long.buffer)).toBe(true)
  await dialog.getByRole("button", { name: /添加到对话/ }).click()
  await send(page, "复用原文")
  await expect.poll(async () => (await stored(page)).entries[0].threads.length).toBe(2)
  expect(api.chats[1]).not.toContain("原件结尾")
  const data = await settings(page)
  await data.getByRole("checkbox", { name: "包含原始文件" }).check()
  const copy = JSON.parse(await backup(page))
  expect(copy.originals).toHaveLength(1)
  const before = await stored(page)
  copy.originals[0].data = "YWJj"
  await restore(page, JSON.stringify(copy))
  await expect(data.getByRole("alert")).toContainText("导入失败")
  expect(await stored(page)).toEqual(before)
})

test("旧版备份和无原件历史可打开，默认备份不含原件，勾选后清空再导入能恢复原件", async ({ page }) => {
  await start(page)
  const old = {
    format: "new-api-chat/1", conversations: [{ title: "旧资料", status: "regular", headId: "a", messages: [
      { parentId: null, message: {
        role: "user", id: "a", content: [{ type: "text", text: "打开旧记录" }], createdAt: new Date().toISOString(),
        attachments: [{ type: "document", id: "old", name: "旧资料.txt", content: [{ type: "text", text: "只有旧版正文" }] }],
      } },
    ] }],
  }
  await settings(page)
  await restore(page, JSON.stringify(old))
  await expect(page.getByText(/已导入 1 条对话/)).toBeVisible()
  await page.reload()
  await page.getByRole("navigation").getByText("旧资料").click()
  await expect(page.getByText("打开旧记录")).toBeVisible()
  const dialog = await library(page)
  await dialog.locator("summary").click()
  await expect(dialog.getByText("只有旧版正文")).toBeVisible()
  await expect(dialog.getByRole("button", { name: /下载原件/ })).toHaveCount(0)
  await dialog.getByRole("button", { name: "关闭" }).click()
  await upload(page, sample)
  await send(page, "加入新文件")
  const data = await settings(page)
  const include = data.getByRole("checkbox", { name: /包含原始文件/ })
  await expect(include).not.toBeChecked()
  expect(await backup(page)).not.toMatch(/"originals"|"fileId"/)
  await include.check()
  const copy = await backup(page)
  expect(JSON.parse(copy).originals[0].data).toBe(sample.buffer.toString("base64"))
  await data.getByRole("button", { name: "清空本机对话记录" }).click()
  await page.getByRole("button", { name: "确认清空" }).click()
  await expect.poll(async () => (await stored(page)).blobs).toEqual([])
  await settings(page)
  await restore(page, copy)
  await expect(page.getByText(/已导入 1 条对话/)).toBeVisible()
  await data.getByRole("button", { name: /资料库.*原件已用/ }).click()
  expect(await download(page, sample.name)).toEqual(sample.buffer)
  await dialog.getByRole("button", { name: /删除原件/ }).click()
  await expect(dialog).toContainText("对话「旧资料」")
  await expect(dialog).toContainText("无法再下载原件")
  await dialog.getByRole("button", { name: "取消" }).click()
  await dialog.getByRole("button", { name: /删除原件/ }).click()
  await dialog.getByRole("button", { name: "确认删除" }).click()
  await expect(dialog.getByRole("button", { name: /下载原件/ })).toHaveCount(0)
  await expect(dialog).toContainText("仅保存正文")
  expect((await stored(page)).blobs).toEqual([])
})
