import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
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
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "打开对话列表" }).click()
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

const warning = (page: Page) => page.getByRole("alertdialog", { name: "上下文过长" })

async function setLimit(page: Page, limit: number) {
  const field = (await edit(page)).getByRole("spinbutton", { name: "上下文上限（字符）" })
  await field.fill(String(limit))
  await save(page)
}

for (const width of [1280, 390]) {
  test(width + " 上下文预警按模型计算附件，取消和 Esc 不丢稿，确认只发送一次", async ({ page, api }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" })
    await start(page)
    const editor = await edit(page)
    const limit = editor.getByRole("spinbutton", { name: "上下文上限（字符）" })
    await expect(limit).toHaveValue("200000")
    await limit.fill("0")
    await page.getByRole("button", { name: "保存模型" }).click()
    await expect(editor).toBeVisible()
    await limit.fill("40")
    await editor.getByRole("switch", { name: "发送温度参数" }).scrollIntoViewIfNeeded()
    await checkWidth(page)
    await page.screenshot({ path: info.outputPath("model-options.png"), animations: "disabled" })
    await save(page)
    await page.reload()
    await expect(page.getByRole("combobox")).toBeVisible()
    await upload(page, paper("附件.pdf", "summarize this short document"))
    const box = page.getByRole("textbox", { name: "输入问题" })
    const send = page.getByRole("button", { name: "发送", exact: true })
    const dialog = warning(page)
    await box.fill("请概括")
    await send.click()
    await expect(dialog).toContainText("40")
    await checkWidth(page)
    await page.screenshot({ path: info.outputPath("warning.png"), animations: "disabled" })
    await dialog.getByRole("button", { name: "取消" }).click()
    await expect(box).toHaveValue("请概括")
    await expect(page.getByRole("button", { name: "移除 附件.pdf" })).toBeVisible()
    await expect(page.locator("[data-role=user]")).toHaveCount(0)
    expect(api.chats).toHaveLength(0)
    if (width === 1280) {
      await box.press("Enter")
      await expect(dialog).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      expect(api.chats).toHaveLength(0)
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: /DeepSeek Chat/ }).click()
      await send.click()
    } else {
      await send.click()
      await dialog.getByRole("button", { name: "仍然发送" }).click()
    }
    await expect(page.getByText(reply)).toBeVisible()
    expect(api.chats).toHaveLength(1)
    expect(JSON.parse(api.chats[0])).toMatchObject({
      model: width === 1280 ? "deepseek-chat" : site.defaultModel,
      input: [{ role: "user", content: expect.stringContaining("summarize this short document") }],
    })
    await expect(page.locator("[data-role=user]")).toHaveCount(1)
  })
}

const p5Message = "Your input exceeds the context window of this model. Please adjust your input and try again."
function p5Failure() {
  const error = { code: "context_length_exceeded", message: p5Message }
  const failed = { type: "response.failed", response: { status: "failed", error } }
  return { contentType: "text/event-stream", body: "data: " + JSON.stringify(failed) + "\n\n" }
}

test("超限错误出现时就恢复提问，等待历史写入期间清空的新草稿不会被旧问题填回", async ({ page, api }) => {
  await start(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key)
      if (!String(key).includes(":messages:") || !String(value).includes("Your input exceeds")) return request
      IDBObjectStore.prototype.put = put
      const tx = this.transaction
      Object.defineProperty(tx, "oncomplete", {
        set(listener) {
          tx.addEventListener("complete", event => {
            window.addEventListener("resumeWrite", () => listener.call(tx, event), { once: true })
            document.body.dataset.write = "pending"
          })
        },
      })
      return request
    }
  })
  await page.route(site.apiBase + "/v1/responses", route => route.fulfill(p5Failure()), { times: 1 })
  const box = page.getByRole("textbox", { name: "输入问题" })
  const retry = page.getByRole("button", { name: "只保留最近几轮后重新发送" })
  await box.fill("等待写入的提问")
  await box.press("Enter")
  await expect(retry).toBeVisible()
  expect.soft(await box.inputValue()).toBe("等待写入的提问")
  await expect(page.locator("body")).toHaveAttribute("data-write", "pending")
  await box.fill("清空我正在输入的新稿")
  await box.clear()
  await page.evaluate(() => new Promise<void>(resolve => {
    window.dispatchEvent(new Event("resumeWrite"))
    requestAnimationFrame(() => resolve())
  }))
  await expect(box).toHaveValue("")
  expect(api.chats).toHaveLength(0)
  await page.reload()
  await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "等待写入的提问" }).click()
  await expect(retry).toBeVisible()
  await expect(box).toHaveValue("")
  await retry.click()
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0]).input).toEqual([{ role: "user", content: "等待写入的提问" }])
})

test("另一会话的失败不会填回当前会话已清空的旧问题，再切回也不误恢复", async ({ page }) => {
  await start(page)
  const box = page.getByRole("textbox", { name: "输入问题" })
  const sidebar = page.getByRole("navigation", { name: "对话列表" })
  let fail!: () => void
  const gate = new Promise<void>(resolve => { fail = resolve })
  await page.route(site.apiBase + "/v1/responses", async route => {
    if (route.request().postData()?.includes("后台问题")) await gate
    await route.fulfill(p5Failure())
  })
  await box.fill("前台问题")
  await box.press("Enter")
  await expect(box).toHaveValue("前台问题")
  await expect(page.getByRole("alert")).toContainText(p5Message)
  await box.clear()
  await sidebar.getByRole("button", { name: "新对话" }).click()
  await box.fill("后台问题")
  await box.press("Enter")
  await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key)
      if (String(key).includes(":messages:") && String(value).includes("后台问题") && String(value).includes("Your input exceeds")) {
        IDBObjectStore.prototype.put = put
        this.transaction.addEventListener("complete", () => { document.body.dataset.background = "settled" })
      }
      return request
    }
  })
  try {
    await sidebar.getByRole("button", { name: "前台问题" }).click()
    await expect(page.getByRole("alert")).toContainText(p5Message)
  } finally { fail() }
  await expect(page.locator("body")).toHaveAttribute("data-background", "settled")
  await expect(box).toHaveValue("")
  await sidebar.getByRole("button", { name: "后台问题" }).click()
  await expect(page.getByRole("alert")).toContainText(p5Message)
  await expect(box).toHaveValue("")
})

for (const width of [1280, 390]) {
  test(width + " 长文超限后立即改写草稿并缩短重发，保留完整新稿和原附件", async ({ page, api }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
    await start(page)
    for (const question of ["问题一", "问题二", "问题三", "问题四"]) {
      await send(page, question)
      await expect(page.getByText(reply)).toHaveCount(api.chats.length)
      await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0)
    }
    await page.route(site.apiBase + "/v1/responses", route => route.fulfill(p5Failure()), { times: 1 })
    await upload(page, paper("长文.pdf", ...Array(61).fill("body"), "final page code"))
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("查最后一页独有代号")
    await box.press("Enter")
    const retry = page.getByRole("button", { name: "只保留最近几轮后重新发送" })
    await expect(retry).toBeVisible()
    await box.fill("新草稿不能被抹掉")
    expect(await box.inputValue()).toBe("新草稿不能被抹掉")
    api.reply = "已读到最后一页"
    await retry.click()
    await expect(page.getByText(api.reply)).toBeVisible()
    await expect(box).toHaveValue("新草稿不能被抹掉")
    expect(api.chats).toHaveLength(5)
    expect(JSON.parse(api.chats[4]).input).toHaveLength(5)
    expect(api.chats[4]).toContain("查最后一页独有代号")
    expect(api.chats[4]).toContain("final page code")
    expect(api.chats[4]).not.toContain("新草稿")
  })
}

test("P5 流内超限只重发最近五条，保留原附件和必用搜索，不覆盖新草稿或改变下次条数", async ({ page, api }, info) => {
  await start(page)
  for (const [index, question] of ["旧问题", "问题二", "问题三"].entries()) {
    await send(page, question)
    await expect(page.locator("[data-role=assistant]")).toHaveCount(index + 1)
    await expect.poll(() => api.chats.length).toBe(index + 1)
    await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0)
  }
  const requests: string[] = []
  await page.route(site.apiBase + "/v1/responses", route => {
    requests.push(route.request().postData()!)
    if (requests.length === 1) return route.fulfill(p5Failure())
    return route.fulfill({ json: { output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ text: requests.length === 2 ? "已缩短重发" : "已恢复原设置" }] },
    ] } })
  })
  await upload(page, paper("问答.pdf", "paper contents"))
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("文中资料")
  await box.press("Enter")
  const alert = page.getByRole("alert")
  await expect(alert).toContainText("上下文")
  await expect(alert).toContainText("HTTP 200")
  await expect(alert).toContainText(p5Message)
  await expect(box).toHaveValue("文中资料")
  await page.screenshot({ path: info.outputPath("context-error.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath("context-error-mobile.png"), animations: "disabled" })
  await page.setViewportSize({ width: 1280, height: 800 })
  await box.fill("下一份资料")
  await upload(page, paper("新稿.pdf", "new draft"))
  const retry = alert.getByRole("button", { name: "只保留最近几轮后重新发送" })
  await setLimit(page, 5)
  await retry.click()
  await warning(page).getByRole("button", { name: "取消" }).click()
  expect(requests).toHaveLength(1)
  await retry.click()
  await warning(page).getByRole("button", { name: "仍然发送" }).click()
  await expect(page.getByText("已缩短重发")).toBeVisible()
  expect(requests).toHaveLength(2)
  const first = JSON.parse(requests[0])
  expect(first.input).toHaveLength(7)
  expect(requests[0]).toContain("paper contents")
  expect(first.tool_choice).toBe("required")
  expect(JSON.parse(requests[1])).toEqual({ ...first, input: first.input.slice(-5) })
  await expect(page.locator("[data-role=user]")).toHaveCount(4)
  await expect(box).toHaveValue("下一份资料")
  await expect(page.getByRole("button", { name: "移除 新稿.pdf" })).toBeVisible()
  await box.press("Enter")
  await warning(page).getByRole("button", { name: "仍然发送" }).click()
  await expect(page.getByText("已恢复原设置")).toBeVisible()
  expect(requests).toHaveLength(3)
  expect(requests[2]).toContain("旧问题")
  expect(requests[2]).toContain("new draft")
  expect(JSON.parse(requests[2])).not.toHaveProperty("tool_choice")
})

test("发送前读取项目最新资料，确认只发送已检查的快照，下一问重新检查", async ({ page, api }) => {
  await start(page)
  await setLimit(page, 50)
  await page.getByRole("button", { name: "新建项目" }).click()
  await page.getByLabel("项目名称").fill("项目预检")
  await page.getByRole("button", { name: "创建项目" }).click()
  await expect(page.getByRole("heading", { name: "项目预检" })).toBeVisible()
  // 模拟另一标签页改动资料，本页目录仍是创建时的内容。
  const replaceFiles = (text: string) => page.evaluate(text => new Promise<void>((resolve, reject) => {
    const db = indexedDB.open("keyval-store")
    db.onerror = () => reject(db.error)
    db.onsuccess = () => {
      const tx = db.result.transaction("keyval", "readwrite")
      tx.oncomplete = () => { db.result.close(); resolve() }
      tx.onerror = () => reject(tx.error)
      const cursor = tx.objectStore("keyval").openCursor()
      cursor.onsuccess = () => {
        const row = cursor.result
        if (!row) return
        if (!String(row.key).endsWith(":projects")) return row.continue()
        const projects = row.value
        projects[0].files = [{ name: "资料.txt", text }]
        row.update(projects)
      }
    }
  }), text)
  const first = "初稿".repeat(60)
  const second = "修订稿".repeat(80)
  await replaceFiles(first)
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("总结")
  await box.press("Enter")
  const dialog = warning(page)
  await expect(dialog).toBeVisible()
  expect(api.chats).toHaveLength(0)
  await replaceFiles(second)
  await dialog.getByRole("button", { name: "仍然发送" }).click()
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats[0]).toContain(first)
  expect(api.chats[0]).not.toContain(second)
  await box.fill("继续")
  await box.press("Enter")
  await dialog.getByRole("button", { name: "仍然发送" }).click()
  await expect.poll(() => api.chats.length).toBe(2)
  expect(api.chats[1]).toContain(second)
})

for (const temporary of [false, true]) {
  test((temporary ? "临时" : "普通") + "聊天重新手写同样的提问不重发旧附件", async ({ page, api }) => {
    await start(page)
    if (temporary) await page.getByRole("button", { name: "临时聊天", exact: true }).click()
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    await page.getByRole("spinbutton", { name: "上下文条数" }).fill("1")
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.route(site.apiBase + "/v1/responses", route => route.fulfill({
      status: 413, body: "文档太长",
    }), { times: 1 })
    await upload(page, paper("一次.pdf", "only once"))
    if (temporary) await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("同一个问题")
    await box.press("Enter")
    await expect(page.getByRole("alert")).toContainText("HTTP 413")
    if (!temporary) {
      await expect(box).toHaveValue("同一个问题")
      await box.fill("新稿")
    }
    await box.fill("同一个问题")
    if (!temporary) {
      await page.getByRole("button", { name: "只保留最近几轮后重新发送" }).click()
      await expect(page.getByText(reply)).toBeVisible()
      await expect(box).toHaveValue("同一个问题")
    }
    await box.press("Enter")
    await expect.poll(() => api.chats.length).toBe(temporary ? 1 : 2)
    const request = JSON.parse(api.chats.at(-1)!)
    expect(request.input).toEqual([{ role: "user", content: "同一个问题" }])
    expect(request).not.toHaveProperty("tool_choice")
    await expect(page.locator("[data-role=user]")).toHaveCount(2)
  })
}

// 这些草稿和附件回归检查「本次必用」的单次语义。工作模式关闭时仍走该入口。
// 默认开启时的连续生图、参数快照和取消见 image-agent.spec.ts。
const singleImageTool = { features: { work: false } }
const sameQuestion = "test-new-doc"

async function restoreWithFile(page: Page) {
  await start(page, singleImageTool)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await page.getByRole("spinbutton", { name: "上下文条数" }).fill("1")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  let original = ""
  await page.route(site.apiBase + "/v1/responses", route => {
    original = route.request().postData()!
    return route.fulfill(p5Failure())
  }, { times: 1 })
  await upload(page, { name: "original.txt", mimeType: "text/plain", buffer: Buffer.from("资料记号ORIGINAL") })
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill(sameQuestion)
  await box.press("Enter")
  const retry = page.getByRole("button", { name: "只保留最近几轮后重新发送" })
  await expect(retry).toBeVisible()
  await expect(box).toHaveValue(sameQuestion)
  expect(original).toContain("资料记号ORIGINAL")
  expect(JSON.parse(original)).toMatchObject({ tools: [{ name: "generate_image" }], tool_choice: "required" })
  return { box, retry, original }
}

for (const width of [1280, 390]) {
  for (const mode of ["直接全选覆盖", "同一事件中删除并重填"]) {
    test(width + " 恢复提问后" + mode + "同文，回车只发新稿，不带原附件和必用工具", async ({ page, api }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
      const { box } = await restoreWithFile(page)
      if (mode === "直接全选覆盖") {
        await box.selectText()
        await page.keyboard.insertText(sameQuestion)
        await box.press("Enter")
      } else {
        await box.evaluate((area: HTMLTextAreaElement, text) => {
          area.focus()
          area.select()
          document.execCommand("delete")
          document.execCommand("insertText", false, text)
          area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
        }, sameQuestion)
      }
      await expect(page.getByText(reply)).toBeVisible()
      expect(api.chats).toHaveLength(1)
      const body = JSON.parse(api.chats[0])
      expect(body.input).toEqual([{ role: "user", content: sameQuestion }])
      expect(body).not.toHaveProperty("tool_choice")
      await expect(page.locator("[data-role=user]")).toHaveCount(2)
    })
  }
}

test("全选覆盖同文后缩短重发旧问题，保留原附件和工具，不清除同文新稿", async ({ page }) => {
  const { box, retry, original } = await restoreWithFile(page)
  const result = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  await page.route(site.apiBase + "/v1/images/generations", route =>
    route.fulfill({ json: { data: [{ b64_json: result }] } }))
  const requests: string[] = []
  await page.route(site.apiBase + "/v1/responses", route => {
    requests.push(route.request().postData()!)
    const draw = { type: "function_call", name: "generate_image", call_id: "draw", arguments: JSON.stringify({ prompt: "画画" }) }
    const answer = { type: "message", content: [{ text: "原问题已重发" }] }
    return route.fulfill({ json: { output: [requests.length === 1 ? draw : answer] } })
  })
  await box.selectText()
  await page.keyboard.insertText(sameQuestion)
  await retry.click()
  await expect(page.getByText("原问题已重发")).toBeVisible()
  expect(JSON.parse(requests[0])).toEqual(JSON.parse(original))
  await expect(page.locator("[data-role=user]")).toHaveCount(1)
  await expect(box).toHaveValue(sameQuestion)
})

test("切换会话时立即改稿不影响原会话未触碰的恢复稿，回车保留原附件", async ({ page, api }) => {
  const { box } = await restoreWithFile(page)
  const sidebar = page.getByRole("navigation", { name: "对话列表" })
  await sidebar.getByRole("button", { name: "新对话" }).evaluate((button: HTMLButtonElement) => {
    button.click()
    document.execCommand("insertText", false, "另一会话的新稿")
  })
  await expect(box).toHaveValue("另一会话的新稿")
  await sidebar.getByRole("button", { name: sameQuestion }).click()
  await expect(box).toHaveValue(sameQuestion)
  await box.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).toContain("资料记号ORIGINAL")
  expect(JSON.parse(api.chats[0])).not.toHaveProperty("tool_choice")
  await expect(page.locator("[data-role=user]")).toHaveCount(1)
})

test("切回有恢复稿的会话时立即输入同文并回车，只发送新文字", async ({ page, api }) => {
  const { box } = await restoreWithFile(page)
  const sidebar = page.getByRole("navigation", { name: "对话列表" })
  await sidebar.getByRole("button", { name: "新对话" }).click()
  await expect(box).toHaveValue("")
  await box.fill(sameQuestion)
  await sidebar.getByRole("button", { name: sameQuestion }).evaluate((button: HTMLButtonElement, question) => {
    button.click()
    const area = document.querySelector<HTMLTextAreaElement>("[data-chat-input]")!
    document.execCommand("insertText", false, question)
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  }, sameQuestion)
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats).toHaveLength(1)
  const body = JSON.parse(api.chats[0])
  expect(body.input).toEqual([{ role: "user", content: sameQuestion }])
  expect(body).not.toHaveProperty("tool_choice")
  await expect(page.locator("[data-role=user]")).toHaveCount(2)
  await sidebar.getByRole("button", { name: "新对话" }).click()
  await expect(box).toHaveValue(sameQuestion)
})

test("重试和重新生成不借用新草稿的必用生图设置，新草稿发出时仍保留自己的选择", async ({ page, api }) => {
  await start(page, singleImageTool)
  await page.route(site.apiBase + "/v1/responses", route => route.fulfill({
    status: 500, body: "服务繁忙",
  }), { times: 1 })
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("原问题")
  await box.press("Enter")
  await expect(box).toHaveValue("原问题")
  await expect(page.getByRole("alert")).toContainText("服务繁忙")
  await box.fill("新草稿")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  for (const name of ["重试", "重新生成"]) {
    api.reply = "回复" + name
    await page.getByRole("button", { name, exact: true }).click()
    await expect.poll(() => api.chats.length).toBe(name === "重试" ? 1 : 2)
    const body = JSON.parse(api.chats.at(-1)!)
    expect(body.input).toEqual([{ role: "user", content: "原问题" }])
    expect(body).not.toHaveProperty("tool_choice")
    await expect(page.getByText(api.reply)).toBeVisible()
    await expect(box).toHaveValue("新草稿")
    await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
  }
  await box.press("Enter")
  await expect.poll(() => api.chats.length).toBe(3)
  expect(JSON.parse(api.chats[2])).toMatchObject({ tools: [{ name: "generate_image" }], tool_choice: "required" })
})

test("编辑早先的问题不借用新草稿选择的工具", async ({ page, api }) => {
  await start(page, singleImageTool)
  await send(page, "原问题")
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("另一个问题")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
  const user = page.locator("[data-role=user]")
  await user.hover()
  await user.getByRole("button", { name: "编辑" }).click()
  const editor = page.getByRole("textbox", { name: "编辑问题" })
  await editor.fill("编辑后的问题")
  await editor.press("Enter")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[1]).input).toEqual([{ role: "user", content: "编辑后的问题" }])
  expect(JSON.parse(api.chats[1])).not.toHaveProperty("tool_choice")
  await expect(box).toHaveValue("另一个问题")
  await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
})

for (const search of [false, true]) {
  test((search ? "搜索" : "普通") + "提问恢复后改选生图，取消保留选择，输入框发送只使用一次新工具", async ({ page }) => {
    await start(page, singleImageTool)
    const requests: string[] = []
    const result = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
    await page.route(site.apiBase + "/v1/images/generations", route =>
      route.fulfill({ json: { data: [{ b64_json: result }] } }))
    await page.route(site.apiBase + "/v1/responses", route => {
      requests.push(route.request().postData()!)
      if (requests.length === 1) return route.fulfill({ status: 400, json: { error: { code: "context_length_exceeded" } } })
      const draw = { type: "function_call", name: "generate_image", call_id: "draw", arguments: JSON.stringify({ prompt: "画画" }) }
      const answer = { type: "message", content: [{ text: "完成" + requests.length }] }
      return route.fulfill({ json: { output: [requests.length === 2 ? draw : answer] } })
    })
    if (search) await (await openComposerMenu(page)).getByRole("menuitem", { name: "搜索网页" }).click()
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("画一幅画")
    await box.press("Enter")
    await expect(page.getByRole("alert")).toContainText("HTTP 400")
    await expect(box).toHaveValue("画一幅画")
    await setLimit(page, 3)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
    const submit = page.getByRole("button", { name: "发送", exact: true })
    const clear = page.getByRole("button", { name: "关闭创建图像" })
    const confirm = warning(page).getByRole("button", { name: "仍然发送" })
    await submit.click()
    await warning(page).getByRole("button", { name: "取消" }).click()
    await expect(clear).toBeVisible()
    expect(requests).toHaveLength(1)
    await submit.click()
    await confirm.click()
    await expect.poll(() => requests.length).toBeGreaterThan(1)
    expect(JSON.parse(requests[1])).toMatchObject({ tools: [{ name: "generate_image" }], tool_choice: "required" })
    await expect(page.getByText("完成3")).toBeVisible()
    await expect(clear).toHaveCount(0)
    await expect(page.locator("[data-role=user]")).toHaveCount(1)
    await box.fill("下一个问题")
    await box.press("Enter")
    await confirm.click()
    await expect(page.getByText("完成4")).toBeVisible()
    expect(JSON.parse(requests[3])).not.toHaveProperty("tool_choice")
  })
}

for (const disable of [false, true]) {
  test("输入框重发恢复的问题时保留附件，" + (disable ? "设置禁用" : "手动取消") + "生图后不再必用", async ({ page, api }) => {
    await start(page, singleImageTool)
    let original = ""
    await page.route(site.apiBase + "/v1/responses", route => {
      original = route.request().postData()!
      return route.fulfill({ status: 500, body: "上游失败" })
    }, { times: 1 })
    await upload(page, paper("描述.pdf", "drawing reference"))
    const choose = async () => (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
    await choose()
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("原图")
    await box.press("Enter")
    await expect(page.getByRole("alert")).toContainText("上游失败")
    await expect(box).toHaveValue("原图")
    expect(JSON.parse(original)).toMatchObject({ tools: [{ name: "generate_image" }], tool_choice: "required" })
    if (disable) {
      const dialog = await settings(page, "模型")
      await dialog.getByRole("switch", { name: "图像生成", exact: true }).click()
      await dialog.getByRole("button", { name: "关闭", exact: true }).click()
    } else {
      await choose()
      await page.getByRole("button", { name: "关闭创建图像" }).click()
    }
    await box.press("Enter")
    await expect.poll(() => api.chats.length).toBe(1)
    const body = JSON.parse(api.chats[0])
    expect(body.input).toEqual([{ role: "user", content: expect.stringContaining("drawing reference") }])
    expect(body).not.toHaveProperty("tool_choice")
    if (disable) expect(body.tools).not.toContainEqual(expect.objectContaining({ name: "generate_image" }))
    await expect(page.getByText(reply)).toBeVisible()
    await expect(page.locator("[data-role=user]")).toHaveCount(1)
  })
}

test("切换会话时回车后立即继续输入，取消待发送并保留新稿", async ({ page, api }) => {
  await start(page)
  await send(page, "history")
  await waitForSavedReply(page, reply)
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  const sidebar = page.getByRole("navigation", { name: "对话列表" })
  await sidebar.getByRole("button", { name: "history" }).evaluate((button: HTMLButtonElement) => {
    button.click()
    const area = document.querySelector<HTMLTextAreaElement>("[data-chat-input]")!
    document.execCommand("insertText", false, "go")
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    document.execCommand("insertText", false, " unsent draft")
  })
  await expect(page.getByText(reply)).toBeVisible()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await expect(box).toHaveValue("go unsent draft")
  expect(api.chats).toHaveLength(1)
  await box.press("Enter")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[1]).input.at(-1)).toEqual({ role: "user", content: "go unsent draft" })
})

for (const change of ["新附件", "新工具"]) {
  test("历史加载期间加入" + change + "取消待发送，保留用户修改", async ({ page, api }) => {
    await start(page, change === "新工具" ? singleImageTool : {})
    await send(page, "history")
    await waitForSavedReply(page, reply)
    await page.reload()
    await expect(page.getByRole("combobox")).toBeVisible()
    // 拦住下一次历史读取的完成通知，让用户可以在资料加载完之前继续改稿。
    await page.evaluate(() => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key)
        if (!String(key).includes(":messages:")) return request
        IDBObjectStore.prototype.get = get
        Object.defineProperty(request, "onsuccess", {
          set(listener) {
            request.addEventListener("success", event => {
              window.addEventListener("resumeHistory", () => listener.call(request, event), { once: true })
              document.body.dataset.history = "pending"
            })
          },
        })
        return request
      }
    })
    const sidebar = page.getByRole("navigation", { name: "对话列表" })
    await sidebar.getByRole("button", { name: "history" }).click()
    await expect(page.locator("body")).toHaveAttribute("data-history", "pending")
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("go")
    await box.press("Enter")
    if (change === "新附件") await upload(page, paper("新附件.pdf", "new draft"))
    else await (await openComposerMenu(page)).getByRole("menuitem", { name: "创建图像" }).click()
    await page.evaluate(() => window.dispatchEvent(new Event("resumeHistory")))
    await expect(page.getByText(reply)).toBeVisible()
    await expect(box).toHaveValue("go")
    if (change === "新附件") await expect(page.getByRole("button", { name: "移除 新附件.pdf" })).toBeVisible()
    else await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
    expect(api.chats).toHaveLength(1)
    await box.press("Enter")
    await expect.poll(() => api.chats.length).toBe(2)
    if (change === "新附件") expect(api.chats[1]).toContain("new draft")
    else expect(JSON.parse(api.chats[1])).toMatchObject({ tools: [{ name: "generate_image" }], tool_choice: "required" })
  })
}

for (const question of ["go", "go-go"]) {
  test("点开历史会话后立即" + (question === "go" ? "回车" : "点击发送") + "等待历史加载后再预警", async ({ page, api }) => {
    await start(page)
    api.reply = "answer1"
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("history")
    await box.press("Enter")
    await expect(page.getByText(api.reply)).toBeVisible()
    await waitForSavedReply(page, api.reply)
    // 此前的对话都能压缩，上限要比新问题还短才会提醒。
    await setLimit(page, 1)
    await page.reload()
    await expect(page.getByRole("combobox")).toBeVisible()
    await box.fill("新对话里的草稿")
    const sidebar = page.getByRole("navigation", { name: "对话列表" })
    await sidebar.getByRole("button", { name: "history" }).evaluate((button: HTMLButtonElement, question) => {
      button.click()
      const area = document.querySelector<HTMLTextAreaElement>("[data-chat-input]")!
      document.execCommand("insertText", false, question)
      if (question === "go") area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      else area.form!.querySelector<HTMLButtonElement>("button[aria-label=发送]")!.click()
    }, question)
    await expect(warning(page)).toContainText(String("historyanswer1".length + question.length) + " 个字符")
    expect(api.chats).toHaveLength(1)
    await warning(page).getByRole("button", { name: "仍然发送" }).click()
    await expect.poll(() => api.chats.length).toBe(2)
    expect(JSON.parse(api.chats[1]).input).toEqual([
      { role: "user", content: "history" }, { role: "assistant", content: api.reply }, { role: "user", content: question },
    ])
    await sidebar.getByRole("button", { name: "新对话" }).click()
    await expect(box).toHaveValue("新对话里的草稿")
  })
}

test("编辑、重新生成、失败重试和原样重发均先确认，取消不改变分支", async ({ page }) => {
  await start(page)
  await setLimit(page, 3)
  const requests: string[] = []
  await page.route(site.apiBase + "/v1/responses", route => {
    requests.push(route.request().postData()!)
    if (requests.length === 2) return route.fulfill({ status: 429, body: "稍后再来 sk-secret" })
    return route.fulfill({ json: { output: [{ type: "message", content: [{ text: "回复" + requests.length }] }] } })
  })
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("🌾🌾🌾")
  await box.press("Enter")
  await expect(page.getByText("回复1")).toBeVisible()
  const user = page.locator("[data-role=user]")
  await user.hover()
  await user.getByRole("button", { name: "编辑" }).click()
  const editor = page.getByRole("textbox", { name: "编辑问题" })
  const dialog = warning(page)
  const confirm = dialog.getByRole("button", { name: "仍然发送" })
  const cancel = dialog.getByRole("button", { name: "取消" })
  await editor.fill("四个字符")
  await editor.press("Enter")
  await cancel.click()
  await expect(editor).toHaveValue("四个字符")
  expect(requests).toHaveLength(1)
  await page.getByRole("button", { name: "重新发送", exact: true }).click()
  await confirm.click()
  await expect(page.getByRole("alert")).toContainText("HTTP 429 稍后再来 [已隐藏]")
  await expect(box).toHaveValue("四个字符")
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await cancel.click()
  await expect(box).toHaveValue("四个字符")
  expect(requests).toHaveLength(2)
  await box.press("Enter")
  await confirm.click()
  await expect(page.getByText("回复3")).toBeVisible()
  await expect(box).toHaveValue("")
  const regenerate = page.getByRole("button", { name: "重新生成", exact: true })
  await regenerate.click()
  await cancel.click()
  await expect(page.getByText("回复3")).toBeVisible()
  expect(requests).toHaveLength(3)
  await regenerate.click()
  await confirm.click()
  await expect(page.getByText("回复4")).toBeVisible()
  expect(requests).toHaveLength(4)
  for (const data of requests.slice(1)) expect(JSON.parse(data).input).toEqual([{ role: "user", content: "四个字符" }])
  await expect(user).toHaveCount(1)
})

async function pdfPreference(page: Page, override?: boolean) {
  return page.evaluate(({ id, override }) => {
    const key = Object.keys(localStorage).find(k => k.endsWith(":models"))!
    const models = JSON.parse(localStorage.getItem(key)!)
    const model = models.find((item: { id: string }) => item.id === id)
    if (override !== undefined) {
      model.pdf = override
      localStorage.setItem(key, JSON.stringify(models))
    }
    return model.pdf
  }, { id: site.defaultModel, override })
}

test("两种接口都隐藏 PDF 直读，保留站点初值和既有模型的手动关闭设置", async ({ page }, info) => {
  await start(page, { pdfModels: [site.defaultModel] })
  const editor = await edit(page)
  const pdf = editor.getByRole("switch", { name: "直接读取 PDF" })
  await expect(pdf).toHaveCount(0)
  await editor.getByLabel("对话接口").selectOption("chat")
  await expect(pdf).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("pdf-model.png"), animations: "disabled" })
  await save(page)
  expect(await pdfPreference(page)).toBe(true)
  await pdfPreference(page, false)
  await page.reload()
  await edit(page)
  await expect(pdf).toHaveCount(0)
  await expect(editor.getByLabel("对话接口")).toHaveValue("chat")
  await editor.getByLabel("对话接口").selectOption("responses")
  await save(page)
  expect(await pdfPreference(page)).toBe(false)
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
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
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
  await expect(editor.getByRole("switch", { name: "直接读取 PDF" })).toHaveCount(0)
  await editor.getByRole("switch", { name: /多模态/ }).click()
  await save(page)
  expect(await pdfPreference(page)).toBe(false)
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
