import { expect, type Page } from "@playwright/test"
import { button, pick, restoreAll, selectAnswer } from "./artifact-fixtures"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { reply, site, test, waitForSavedReply } from "./mock-api"
import { ask, calculate, completions, latch, plan, responses, setup, shot, turn, useCompletions } from "./task-fixtures"

async function general(page: Page) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, "通用")
}

test("中文选字时两个触发符都不打开菜单、不提交，命令只设置本轮", async ({ page, api }) => {
  await setup(page, 390, "light", "")
  const input = page.locator("[data-chat-input]")
  for (const char of ["@", "/"]) {
    await input.fill("")
    await input.dispatchEvent("compositionstart")
    await page.keyboard.insertText(char)
    await expect(page.getByRole("listbox")).toHaveCount(0)
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, keyCode: 229 })
    await expect(input).toHaveValue(char)
    await input.fill("中文")
    await input.dispatchEvent("compositionend", { data: "中文" })
  }
  await input.fill("/")
  const options = page.getByRole("option")
  await expect(options).toHaveCount(5)
  await expect(options).toHaveText([/\/code.*编程/, /\/search.*搜索网页/, /\/image.*创建图像/, /\/research.*深度研究.*分工检索/, /\/page.*添加到页面/])
  await shot(page, "AZ/commands-390")
  await input.press("ArrowDown")
  await input.press("Enter")
  await expect(input).toHaveValue("")
  await expect(button(page, "关闭搜索网页")).toBeVisible()
  await input.fill("/image")
  await page.getByRole("option", { name: /创建图像/ }).click()
  await expect(button(page, "关闭创建图像")).toBeVisible()
  await button(page, "关闭创建图像").click()
  await button(page, "关闭搜索网页").click()
  await pick(page, ["example.js", "const ok = true"])
  await input.fill("/code")
  await page.getByRole("option", { name: /编程/ }).click()
  await expect(button(page, "返回聊天")).toHaveText("编程")
  expect(api.chats).toHaveLength(0)
  await ask(page, "检查代码")
  await waitForSavedReply(page, reply)
  expect(api.chats[0]).toContain("propose_change")
  await expect(button(page, "返回聊天")).toHaveCount(0)
  await ask(page, "普通对话")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(api.chats[1]).not.toContain("propose_change")
})

test("窄屏顶部完整显示英文强度和模型版本，发送键维持原尺寸，输入框占满余下宽度", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
  await setup(page, 390, "light", "")
  const picker = page.getByRole("combobox", { name: /Current model/ })
  await picker.click()
  await page.getByRole("radio", { name: "Extra High", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(picker).toContainText("Extra High")
  await expect(picker).toContainText("6.3")
  await expect(picker).toContainText("6.3 Astra")
  await expect(picker).toHaveAccessibleName("Current model GPT-6.3 Astra Extra High")
  expect(await picker.locator(".truncate").evaluateAll(items => items.map(item => item.scrollWidth - item.clientWidth))).toEqual([0])
  await expect(button(page, "Send")).toHaveCSS("width", "36px")
  expect((await page.locator("[data-chat-input]").boundingBox())!.width).toBeGreaterThan(220)
  await shot(page, "AZ/english-390")
})

test("手写指令完整保留，组合输入未发结束事件时后续键入恢复菜单", async ({ page, api }) => {
  await setup(page, 390, "light", "")
  const input = page.locator("[data-chat-input]")
  await input.dispatchEvent("compositionstart")
  await page.keyboard.insertText("临时")
  await input.press("Backspace")
  await input.fill("@")
  await expect(page.getByRole("listbox")).toBeVisible()
  const raw = ':file[x] :tool{label="a" name="a"} :file[b]{name=x}'
  await input.fill(raw)
  await expect(page.locator("[data-slot=context-display-trigger]")).toHaveAccessibleName("约 " + raw.length + " / 200000 字符")
  await input.press("Enter")
  await waitForSavedReply(page, reply)
  await expect(page.locator("[data-role=user]")).toContainText(raw)
  await expect(page.locator("[data-slot=directive-text-chip]")).toHaveCount(0)
  await ask(page, "再问")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[0]).input[0].content).toBe(raw)
  expect(JSON.parse(api.chats[1]).input[0].content).toBe(raw)
})

test("无原件备份的文字、扫描和图片可引用，键盘高亮留在窄屏内，旧回答重跑不带编程草稿", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "数据")
  const createdAt = "2026-01-01T00:00:00.000Z"
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  const attachments = [
    { id: "img", name: "原图.png", type: "image", contentType: "image/png", content: [{ type: "image", image }] },
    { id: "pdf", name: "扫描.pdf", type: "document", contentType: "application/pdf", content: [{ type: "image", image }],
      info: { pages: 1, scanPages: 1, characters: 0, scanned: true } },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: "text-" + i, name: "资料" + i + ".txt", contentType: "text/plain", type: "document",
      content: [{ type: "text", text: "未带原件的正文" + i }],
    })),
  ]
  await restoreAll(page, { format: "new-api-chat/1", projects: [
    { name: "待核对项目", instructions: "", files: [{ name: "未确认.txt", text: "待确认" }] },
  ], conversations: [{
    title: "导入的旧会话", status: "regular", headId: "answer", messages: [
      { parentId: null, message: { role: "user", id: "question", createdAt, attachments, content: [{ type: "text", text: "旧问题" }] } },
      { parentId: "question", message: { role: "assistant", id: "answer", createdAt, content: [{ type: "text", text: "旧回答" }] } },
    ],
  }] })
  await button(settings, "关闭").click()
  await page.getByRole("navigation").getByText("导入的旧会话").click()
  await expect(page.getByText("旧回答")).toBeVisible()
  const input = page.locator("[data-chat-input]")
  await input.fill("/code")
  await page.getByRole("option", { name: /编程/ }).click()
  await button(page, "重新生成").click()
  await waitForSavedReply(page, api.reply)
  expect(api.chats[0]).not.toContain("propose_change")
  await expect(button(page, "返回聊天")).toHaveText("编程")
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 440 })
  await input.fill("@")
  const menu = page.getByRole("listbox")
  await expect(menu.getByRole("option")).toHaveCount(14)
  await expect(menu).not.toContainText("未确认")
  for (let i = 0; i < 13; i++) await input.press("ArrowDown")
  const selected = menu.getByRole("option", { selected: true })
  await expect(selected).toContainText("资料11.txt")
  const list = (await menu.boundingBox())!
  const row = (await selected.boundingBox())!
  expect(list.y).toBeGreaterThanOrEqual(0)
  expect(row.y).toBeGreaterThanOrEqual(list.y)
  expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height)
  await shot(page, "AZ/library-390")
  await input.press("Enter")
  await expect(input).toHaveValue(/资料11.txt/)
  for (const name of ["原图.png", "扫描.pdf"]) {
    await input.press("End")
    await page.keyboard.insertText("@")
    await menu.getByRole("option", { name: new RegExp(name) }).click()
    await expect(input).toHaveValue(new RegExp(name))
  }
  await expect(page.locator(".chat-composer .aui-attachment-root")).toHaveCount(3)
  await input.press("Enter")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(api.chats[1]).toContain("未带原件的正文11")
  expect(api.chats[1]).not.toContain("待确认")
  expect(JSON.parse(api.chats[1]).input.at(-1).content.filter((part: { type: string }) => part.type === "input_image")).toHaveLength(2)
})

test("同名备份按正文去重并标明来源，选中后不重复推荐同一份附件", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "数据")
  const conversations = ["甲", "乙"].map(title => ({
    title, status: "regular", headId: "q", messages: [{ parentId: null, message: {
      role: "user", id: "q", createdAt: "2026-01-01T00:00:00.000Z", content: [{ type: "text", text: "问题" }],
      attachments: ["一", "二"].map(id => ({
        id, name: "同名.txt", type: "document", contentType: "text/plain", content: [{ type: "text", text: title + "的材料" }],
      })),
    } }],
  }))
  await page.getByLabel("选择对话备份").setInputFiles({
    name: "备份.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ format: "new-api-chat/1", conversations })),
  })
  await expect(page.getByText(/已导入 2 条对话/)).toBeVisible()
  await button(settings, "关闭").click()
  const input = page.locator("[data-chat-input]")
  await input.fill("@")
  const options = page.getByRole("option", { name: /同名.txt/ })
  await expect(options).toHaveCount(2)
  await expect(options.filter({ hasText: "对话「甲」" })).toBeVisible()
  await shot(page, "AZ/same-name-1280")
  await options.filter({ hasText: "对话「乙」" }).click()
  await expect(input).toHaveValue(/同名.txt/)
  await input.press("End")
  await page.keyboard.insertText("@")
  await expect(options).toHaveText([/附件/, /对话「甲」/])
  await input.press("Escape")
  await input.press("Backspace")
  await input.press("Enter")
  await expect.poll(() => api.chats.length).toBe(1)
  expect(api.chats[0]).not.toContain("甲的材料")
  expect(api.chats[0].split("乙的材料")).toHaveLength(2)
})

for (const reset of [false, true, "compose"] as const) {
  test(reset === "compose" ? "资料读取时开始选字，保留已选附件、不弹菜单和不误发" : reset ? "资料读取时重置同一空会话，新草稿不带旧附件" :
    "资料读取时切换不写入另一会话，也不在原草稿留下未附上的标签", async ({ page, api }) => {
    await setup(page, 1280, "light", "")
    await pick(page, ["慢读.txt", "特殊材料"])
    await ask(page, "此前对话")
    await waitForSavedReply(page, reply)
    const input = page.locator("[data-chat-input]")
    if (reset === true) {
      await button(page, "新对话").click()
      await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
    }
    await input.fill("已有草稿 @")
    const option = page.getByRole("option", { name: /慢读/ })
    await expect(option).toBeVisible()
    await page.evaluate(() => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key)
        if (!String(key).includes(":file:")) return request
        IDBObjectStore.prototype.get = get
        Object.defineProperty(request, "onsuccess", {
          set(listener) {
            request.addEventListener("success", event => {
              window.addEventListener("resumeOriginal", () => listener.call(request, event), { once: true })
              document.body.dataset.original = "pending"
            })
          },
        })
        return request
      }
    })
    await option.click()
    await expect(page.locator("body")).toHaveAttribute("data-original", "pending")
    if (reset === "compose") {
      await input.dispatchEvent("compositionstart")
      await page.keyboard.insertText("中")
      await page.evaluate(() => window.dispatchEvent(new Event("resumeOriginal")))
      await expect(page.locator(".chat-composer .aui-attachment-root")).toHaveCount(1)
      await expect(page.getByRole("listbox")).toHaveCount(0)
      await input.dispatchEvent("compositionend", { data: "中" })
      await expect(input).toHaveValue("已有草稿 @中")
      expect(api.chats).toHaveLength(1)
      await ask(page, "核对材料")
      await expect.poll(() => api.chats.length).toBe(2)
      expect(JSON.parse(api.chats[1]).input.at(-1).content).toContain("特殊材料")
      return
    }
    await button(page, "新对话").click()
    await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
    await expect(input).toHaveValue("")
    await input.fill("另一个草稿")
    await page.evaluate(() => window.dispatchEvent(new Event("resumeOriginal")))
    await expect(button(page, "发送")).toBeEnabled()
    await expect(page.locator(".chat-composer .aui-attachment-root")).toHaveCount(0)
    if (reset) {
      await input.press("Enter")
      await expect.poll(() => api.chats.length).toBe(2)
      expect(api.chats[1]).not.toContain("特殊材料")
      return
    }
    await page.getByRole("navigation").getByText("此前对话").click()
    await expect(input).toHaveValue("已有草稿 @")
    await expect(page.locator(".chat-composer .aui-attachment-root")).toHaveCount(0)
  })
}

test("资料库按原件取回，项目资料和当前附件只引用一次", async ({ page, api }) => {
  await setup(page, 1280, "dark", "")
  const input = page.locator("[data-chat-input]")
  await pick(page, ["旧资料.txt", "去年水稻产量"])
  await ask(page, "原件入库")
  await waitForSavedReply(page, reply)
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await button(page, "新建项目").click()
  await page.getByLabel("项目名称").fill("田间试验")
  await page.getByLabel("添加项目文件").setInputFiles({
    name: "项目文档.txt", mimeType: "text/plain", buffer: Buffer.from("今年水稻资料"),
  })
  await expect(page.getByText(/项目文档.txt/)).toBeVisible()
  await button(page, "创建项目").click()
  await expect(page.getByRole("heading", { name: "田间试验" })).toBeVisible()
  await pick(page, ["本次附件.txt", "当日统计数据"])
  await input.fill("@")
  await expect(page.getByRole("option")).toHaveCount(3)
  await shot(page, "AZ/mention-1280")
  for (const name of ["本次附件.txt", "项目文档.txt", "旧资料.txt"]) {
    await page.getByRole("option", { name: new RegExp(name) }).click()
    await expect(input).toHaveValue(new RegExp(name))
    if (name !== "旧资料.txt") await page.keyboard.insertText("@")
  }
  await expect(page.locator(".aui-composer-attachments")).toContainText("旧资料.txt")
  await expect(button(page, "发送")).toBeEnabled()
  await page.keyboard.insertText("请对照")
  await input.press("Enter")
  await expect.poll(() => api.chats.length).toBe(2)
  for (const text of ["去年水稻产量", "今年水稻资料", "当日统计数据"]) {
    expect(api.chats[1].split(text)).toHaveLength(2)
  }
  await expect(page.locator("[data-slot=directive-text-chip]")).toHaveText(["@本次附件.txt", "@项目文档.txt", "@旧资料.txt"])
  expect(api.chats[1]).not.toContain(":file[")
  expect(api.chats[1]).not.toContain(":nwafu-file")
  expect(api.chats[1]).toContain("@旧资料.txt")
  await checkWidth(page)
})

for (const relative of [false, true]) test(relative ? "手机靠近可见内容区左上角的引文仍可点击" : "手机靠近视口左上角的引文仍可点击", async ({ page, api }) => {
  await setup(page, 390, "light", "")
  api.reply = "水稻育种材料。".repeat(90)
  await ask(page, "阅读")
  await waitForSavedReply(page, api.reply)
  const answer = page.locator("[data-answer] p").first()
  const top = await answer.evaluate(async (node, relative) => {
    const viewport = node.closest(".chat-viewport")!
    const top = relative ? viewport.getBoundingClientRect().top : 0
    // 上游在收到 scroll 时清空选择工具栏，等真实滚动结束再选字。
    const moved = new Promise(resolve => viewport.addEventListener("scrollend", resolve, { once: true }))
    viewport.scrollTop += node.getBoundingClientRect().top - top - 4
    await moved
    return top
  }, relative)
  const position = await answer.evaluate(node => {
    const { x, y } = node.getBoundingClientRect()
    return { y, hit: node.contains(document.elementFromPoint(x + 4, y + 4)) }
  })
  expect(position.y - top).toBeLessThan(12)
  expect(Math.abs(position.y - top - 4)).toBeLessThan(1)
  expect(position.hit).toBe(relative)
  await answer.evaluate(node => {
    const range = document.createRange()
    range.setStart(node.firstChild!, 0)
    range.setEnd(node.firstChild!, 1)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  const quote = button(page, "引用并追问")
  await expect(quote).toBeVisible()
  const box = (await quote.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  await quote.click()
  await expect(page.locator(".chat-composer")).toContainText("水")
})

test("只允许选中助手正文，引用可取消、保留在气泡和预检，空稿上箭头调出问题", async ({ page, api }) => {
  await setup(page, 1280, "dark", "")
  const input = page.locator("[data-chat-input]")
  const usage = page.locator("[data-slot=context-display-trigger]")
  const quote = button(page, "引用并追问")
  await expect(usage).toHaveAccessibleName("约 0 / 200000 字符")
  await ask(page, "首次提问")
  await waitForSavedReply(page, reply)
  await selectAnswer(page, "首次提问")
  await expect(quote).toHaveCount(0)
  await selectAnswer(page, reply)
  await quote.click()
  await expect(input).toBeFocused()
  await expect(page.locator(".chat-composer")).toContainText(reply)
  await button(page, "取消引用").click()
  await expect(page.locator(".chat-composer")).not.toContainText(reply)
  await selectAnswer(page, reply)
  await quote.click()
  await input.fill("请展开")
  const expected = "> " + reply + "\n\n请展开"
  const n = ("首次提问" + reply + expected).length
  await expect(usage).toHaveAccessibleName("约 " + n + " / 200000 字符")
  await usage.hover()
  await expect(page.locator("[data-slot=tooltip-content]")).toContainText("约 " + n + " / 200000 字符")
  await shot(page, "AZ/quote-1280")
  api.reply = "展开后的说明"
  await input.press("Enter")
  await waitForSavedReply(page, api.reply)
  expect(JSON.parse(api.chats[1]).input.at(-1)).toEqual({ role: "user", content: expected })
  const sent = page.locator("[data-role=user]").last()
  await expect(sent).toContainText(reply)
  await expect(sent).toContainText("请展开")
  await input.dispatchEvent("keydown", { key: "ArrowUp", keyCode: 229 })
  await expect(input).toHaveValue("")
  await input.press("ArrowUp")
  await expect(input).toHaveValue("请展开")
  await input.press("ArrowDown")
  await expect(input).toHaveValue("")
  await input.fill("已有草稿")
  await input.press("ArrowUp")
  await expect(input).toHaveValue("已有草稿")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await page.getByRole("spinbutton", { name: "上下文条数" }).fill("1")
  await button(page, "保存").click()
  await expect(usage).toHaveAccessibleName("约 4 / 200000 字符")
  await pick(page, ["用量.txt", "用量变化"])
  await expect(usage).not.toHaveAccessibleName("约 4 / 200000 字符")
  expect(api.chats).toHaveLength(2)
  await selectAnswer(page, api.reply)
  await quote.click()
  await expect(button(page, "取消引用")).toBeVisible()
  await button(page, "新对话").click()
  await expect(page.getByRole("heading", { name: "我们从哪里开始？" })).toBeVisible()
  await expect(button(page, "取消引用")).toHaveCount(0)
  await ask(page, "独立问题")
  await expect.poll(() => api.chats.length).toBe(3)
  expect(JSON.parse(api.chats[2]).input.at(-1)).toEqual({ role: "user", content: "独立问题" })
})

for (const protocol of ["responses", "chat"] as const) {
  test("追问建议只跟随成功的新轮次，每轮最多三项，选择只填入 " + protocol, async ({ page }) => {
    const calls: string[] = []
    await page.route(protocol === "chat" ? completions : responses, route => {
      calls.push(route.request().postData()!)
      return route.fulfill(turn(protocol, route.request().postDataJSON().stream ?
        "第" + calls.length + "次回答" : "  如何应用？ \n\n限制是什么？\n请举例。\n多余的问题"))
    })
    await setup(page, 1280, "light", "")
    if (protocol === "chat") await useCompletions(page)
    await ask(page, "旧问题")
    await waitForSavedReply(page, "第1次回答")
    const settings = await general(page)
    await button(settings, "追问建议，停用").click()
    await page.getByRole("menuitemradio", { name: "开启" }).click()
    await expect(settings).toContainText("开启后每轮会多调用一次模型，消耗额度。")
    await button(settings, "关闭").click()
    expect(calls).toHaveLength(1)
    await ask(page, "只看这个问题")
    const suggestions = page.locator(".aui-thread-followup-suggestion")
    await expect(suggestions).toHaveText(["如何应用？", "限制是什么？", "请举例。"])
    expect(calls).toHaveLength(3)
    const body = JSON.parse(calls[2])
    expect(body).toMatchObject({ stream: false, store: false, model: site.defaultModel })
    const prompt = (body.input ?? body.messages)[0].content
    expect(prompt).toContain("给出 3 个简短的后续问题，每行一个")
    expect(prompt).toContain("只看这个问题")
    expect(prompt).toContain("第2次回答")
    expect(prompt).not.toContain("旧问题")
    expect(prompt).not.toContain("第1次回答")
    await shot(page, "AZ/suggestions-" + protocol)
    await suggestions.first().click()
    await expect(page.locator("[data-chat-input]")).toHaveValue("如何应用？")
    expect(calls).toHaveLength(3)
    await page.locator("[data-chat-input]").press("Enter")
    await expect.poll(() => calls.length).toBe(5)
    await expect(suggestions).toHaveCount(3)
    await page.reload()
    await page.getByRole("navigation").getByText("旧问题").click()
    await expect(page.getByText("第4次回答")).toBeVisible()
    await expect(suggestions).toHaveCount(0)
    expect(calls).toHaveLength(5)
  })
}

test("运行中可改默认操作，修饰键走另一项，编辑排队后保留顺序、强度、引用、附件和主草稿", async ({ page }) => {
  const gate = latch()
  const prompts: string[] = []
  const calls: string[] = []
  await page.route(responses, async route => {
    const raw = route.request().postData()!
    calls.push(raw)
    const n = calls.length
    if (n === 2) return route.fulfill(turn("responses", [plan()]))
    if (n === 3) await gate.ready
    const text = JSON.parse(raw).input.at(-1).content
    if (text) prompts.push(text)
    return route.fulfill(turn("responses", "模拟回答" + n))
  })
  await setup(page, 1280, "dark", "")
  const input = page.locator("[data-chat-input]")
  const progress = page.getByRole("group", { name: "任务进度" })
  const queue = page.locator("[data-slot=message-queue] li")
  await ask(page, "旧问题")
  await waitForSavedReply(page, "模拟回答1")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "核对价格")
  await expect(progress).toContainText("核对方案费用 · 0/1 步")
  await button(progress, "暂停").click()
  await expect(progress).toContainText("已暂停")
  await button(progress, "继续").click()
  await expect(progress).toContainText("核对方案费用")
  await input.fill("只分析成本")
  await input.press("Shift+Enter")
  await expect(input).toHaveValue("只分析成本\n")
  await input.press("Control+Shift+Enter")
  await expect(input).toHaveValue("只分析成本\n")
  await input.press("Enter")
  await expect(input).toHaveValue("")
  await expect(queue).toHaveCount(0)
  await page.locator("[data-slot=run-activity]").getByRole("button", { name: /核对方案费用/ }).click()
  await expect(page.getByText("你已补充 · 只分析成本", { exact: true })).toBeVisible()
  await selectAnswer(page, "模拟回答1")
  await button(page, "引用并追问").click()
  await pick(page, ["补充资料.txt", "新材料二十份"])
  await input.fill("排队第一稿")
  await input.press("Enter")
  await expect(input).toHaveValue("排队第一稿")
  await expect(button(page, "补充当前任务")).toBeDisabled()
  await input.press("Control+Enter")
  await expect(queue).toHaveCount(1)
  await expect(input).toHaveValue("")
  const dialog = await general(page)
  await button(dialog, "运行中发送，补充当前任务").click()
  await page.getByRole("menuitemradio", { name: "排队作为下一问" }).click()
  await expect(button(dialog, "运行中发送，排队作为下一问")).toBeVisible()
  await button(dialog, "关闭").click()
  expect(await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.endsWith(":send-while-running"))?.[1])).toBe("queue")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "高", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "下一项")
  await expect(queue).toHaveCount(2)
  await input.fill("另一个补充")
  await input.press("Meta+Enter")
  await expect(page.getByText("你已补充 · 另一个补充", { exact: true })).toBeVisible()
  await expect(queue).toHaveCount(2)
  await input.fill("保留的草稿")
  await queue.first().getByText("排队第一稿").click()
  const editor = page.getByRole("textbox", { name: "编辑排队消息" })
  await expect(editor).toHaveValue("排队第一稿")
  await editor.fill("更新后的提问")
  await shot(page, "AZ/queue-1280")
  await button(queue.first(), "保存").click()
  await expect(queue).toHaveCount(2)
  await expect(queue.first()).toContainText("更新后的提问")
  await expect(queue.last()).toContainText("下一项")
  await expect(input).toHaveValue("保留的草稿")
  expect(calls).toHaveLength(3)
  gate.release()
  await waitForSavedReply(page, "模拟回答6")
  expect(calls).toHaveLength(6)
  expect(calls[3]).toContain("只分析成本")
  expect(calls[3]).toContain("另一个补充")
  expect(calls[4]).not.toContain("排队第一稿")
  expect(JSON.parse(calls[4]).reasoning.effort).toBe("medium")
  expect(JSON.parse(calls[5]).reasoning.effort).toBe("high")
  expect(prompts.at(-2)).toContain("> 模拟回答1\n\n更新后的提问")
  expect(prompts.at(-2)).toContain("新材料二十份")
  expect(prompts.at(-1)).toBe("下一项")
  expect(calls[5]).not.toContain("新材料二十份")
  await expect(input).toHaveValue("保留的草稿")
})

test("轻度运行时仍可编辑后续排队项，原始长度限制和主稿保留，确认期间派发不重新入队", async ({ page }) => {
  const work = latch()
  const plain = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    const prompt = route.request().postDataJSON().input.at(-1).content
    prompts.push(prompt)
    if (prompt === "开始工作") await work.ready
    if (prompt === "轻度") await plain.ready
    await route.fulfill(turn("responses", "回复" + prompt))
  })
  await setup(page, 1280, "dark", "")
  const input = page.locator("[data-chat-input]")
  const queue = page.locator("[data-slot=message-queue] li")
  const warning = page.getByRole("alertdialog", { name: "上下文过长" })
  const editor = page.getByRole("textbox", { name: "编辑排队消息" })
  const change = async (name: string) => {
    await page.getByRole("combobox", { name: /当前模型/ }).click()
    await page.getByRole("radio", { name, exact: true }).click()
    await page.keyboard.press("Escape")
  }
  await change("中")
  await ask(page, "开始工作")
  await expect(button(page, "暂停任务")).toBeVisible()
  await change("轻度")
  await input.fill("轻度")
  await button(page, "排队作为下一问").click()
  await change("高")
  for (const value of ["高强度", "要删除"]) {
    await input.fill(value)
    await button(page, "排队作为下一问").click()
  }
  await expect(queue).toHaveCount(3)
  work.release()
  await expect.poll(() => prompts).toEqual(["开始工作", "轻度"])
  await expect(queue).toHaveCount(2)
  await input.fill("保留草稿")
  await input.press("Enter")
  await expect(input).toHaveValue("保留草稿\n")
  await input.press("Control+Shift+Enter")
  await input.press("Meta+Shift+Enter")
  await expect(input).toHaveValue("保留草稿\n")
  await button(page, "移除“要删除”").click()
  await button(page, "编辑“高强度”").click()
  await editor.fill("长".repeat(200001))
  await button(queue.first(), "保存").click()
  await expect(warning).toContainText("200000")
  await button(warning, "取消").click()
  await button(queue.first(), "取消").click()
  await expect(queue.first()).toContainText("高强度")
  await button(page, "编辑“高强度”").click()
  await editor.fill("高强度已编辑")
  await button(queue.first(), "保存").click()
  await button(page, "编辑“高强度已编辑”").click()
  await editor.fill("再".repeat(200001))
  await button(queue.first(), "保存").click()
  await expect(warning).toBeVisible()
  plain.release()
  await waitForSavedReply(page, "回复高强度已编辑")
  await button(warning, "仍然发送").click()
  await expect(queue).toHaveCount(0)
  await expect(input).toHaveValue("保留草稿\n")
  expect(prompts).toEqual(["开始工作", "轻度", "高强度已编辑"])
})

test("多个排队项按编辑后的前序提问预检，取消超限不改队列和主草稿", async ({ page }) => {
  const gate = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    prompts.push(route.request().postDataJSON().input.at(-1).content)
    await gate.ready
    await route.fulfill(turn("responses", "任务答复"))
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "开始工作")
  await expect.poll(() => prompts).toEqual(["开始工作"])
  const input = page.locator("[data-chat-input]")
  const queue = page.locator("[data-slot=message-queue] li")
  const warning = page.getByRole("alertdialog", { name: "上下文过长" })
  const editor = page.getByRole("textbox", { name: "编辑排队消息" })
  await input.fill("前项")
  await input.press("Control+Enter")
  await button(page, "编辑“前项”").click()
  const first = "甲".repeat(70000)
  const second = "乙".repeat(199990)
  await editor.fill(first)
  await button(queue.first(), "保存").click()
  await expect(queue.first()).toContainText(first)
  await input.fill(second)
  await expect(page.locator("[data-slot=context-display-trigger]")).toHaveAccessibleName("约 269994 / 200000 字符")
  await input.press("Control+Enter")
  await expect(warning).toContainText("269994")
  await button(warning, "取消").click()
  await expect(input).toHaveValue(second)
  await expect(queue).toHaveCount(1)
  await input.fill("后项")
  await input.press("Control+Enter")
  await expect(queue).toHaveCount(2)
  await input.fill("保留主草稿")
  await button(page, "编辑“后项”").click()
  await editor.fill(second)
  await button(queue.last(), "保存").click()
  await expect(warning).toContainText("269994")
  await button(warning, "取消").click()
  // 压缩前面的对话后放得下，不提醒。
  await editor.fill("乙".repeat(150000))
  await button(queue.last(), "保存").click()
  await expect(warning).toHaveCount(0)
  await expect(queue.last()).toContainText("乙".repeat(150000))
  await expect(queue).toHaveCount(2)
  await expect(queue.first()).toContainText(first)
  await expect(input).toHaveValue("保留主草稿")
  await button(page.getByRole("group", { name: "任务进度" }), "停止").click()
  gate.release()
  await expect(queue).toHaveCount(0)
  expect(prompts).toEqual(["开始工作"])
})

test("取消后慢保存期间保留进度、禁用排队，进度消失后可以立刻发送", async ({ page }) => {
  const gate = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    const prompt = route.request().postDataJSON().input.at(-1).content
    prompts.push(prompt)
    if (prompt === "等待保存") await gate.ready
    await route.fulfill(turn("responses", prompt + "结果"))
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "等待保存")
  await expect.poll(() => prompts).toEqual(["等待保存"])
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key)
      if (!String(key).includes(":messages:") || !String(value).includes('"phase":"cancelled"')) return request
      IDBObjectStore.prototype.put = put
      const tx = this.transaction
      const done = tx.oncomplete!
      tx.oncomplete = event => {
        document.body.dataset.save = "pending"
        window.addEventListener("resumeSave", () => done.call(tx, event), { once: true })
      }
      return request
    }
  })
  const progress = page.getByRole("group", { name: "任务进度" })
  await button(progress, "停止").click()
  gate.release()
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending")
  await expect(progress).toContainText("已取消")
  const input = page.locator("[data-chat-input]")
  await input.fill("新任务")
  await expect(button(page, "排队作为下一问")).toHaveCount(0)
  await input.press("Control+Enter")
  await expect(input).toHaveValue("新任务")
  await expect(page.locator("[data-slot=message-queue] li")).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("resumeSave")))
  await expect(progress).toHaveCount(0)
  await input.press("Enter")
  await expect(page.getByText("新任务结果")).toBeVisible()
  expect(prompts).toEqual(["等待保存", "新任务"])
})

test("最后汇总阶段只显示排队操作，默认回车也能排队", async ({ page }) => {
  const gate = latch()
  const prompts: string[] = []
  await page.route(responses, async route => {
    prompts.push(route.request().postDataJSON().input.at(-1).content)
    const round = prompts.length
    if (round < 24) return route.fulfill(turn("responses", [{ ...calculate, call_id: "sum-" + round }]))
    if (round === 24) await gate.ready
    return route.fulfill(turn("responses", "任务答复" + round))
  })
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "多轮计算")
  await page.locator("[data-chat-input]").fill("排队提问")
  await expect(page.getByText("任务汇总中，请排队发送下一问。")).toBeVisible()
  await expect(button(page, "补充当前任务")).toHaveCount(0)
  await page.locator("[data-chat-input]").press("Enter")
  await expect(page.locator("[data-slot=message-queue] li")).toContainText("排队提问")
  expect(prompts).toHaveLength(24)
  gate.release()
  await waitForSavedReply(page, "任务答复25")
  expect(prompts.at(-1)).toBe("排队提问")
})

test("临时会话追问失败展示脱敏详情，原回答保留，错误轮次不触发建议", async ({ page }) => {
  const calls: boolean[] = []
  await page.route(responses, route => {
    const stream = route.request().postDataJSON().stream
    calls.push(stream)
    if (calls.length === 1) return route.fulfill(turn("responses", "完成主回答"))
    return route.fulfill({ status: 429, json: { error: { message: "稍后再试 sk-browser-test" } } })
  })
  await setup(page, 390, "dark", "")
  await button(page, "临时聊天").click()
  const dialog = await general(page)
  await button(dialog, "追问建议，停用").click()
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await button(dialog, "关闭").click()
  await ask(page, "临时咨询")
  const error = page.getByRole("alert")
  await expect(error).toContainText("HTTP 429 稍后再试 [已隐藏]")
  await expect(error).not.toContainText("sk-browser-test")
  await expect(page.getByText("完成主回答")).toBeVisible()
  await expect(page.locator(".aui-thread-followup-suggestion")).toHaveCount(0)
  await shot(page, "AZ/suggestion-error-390")
  await ask(page, "失败轮次")
  await expect(page.locator("[data-role=assistant]").last().getByRole("alert")).toContainText("HTTP 429")
  expect(calls).toEqual([true, false, true])
})

test.describe("站点停用", () => {
  test.use({ features: { suggestions: false, code: false } })
  test("没有建议开关和编程命令", async ({ page, api }) => {
    await setup(page, 1280, "light", "")
    const dialog = await general(page)
    await expect(dialog.getByText("追问建议")).toHaveCount(0)
    await button(dialog, "关闭").click()
    await page.locator("[data-chat-input]").fill("/")
    await expect(page.getByRole("option")).toHaveText([/\/search/, /\/image/, /\/research.*分工检索/, /\/page.*添加到页面/])
    await page.keyboard.press("Escape")
    await ask(page, "测试")
    await waitForSavedReply(page, reply)
    expect(api.chats).toHaveLength(1)
  })
})

for (const sample of [2, 3, "表情"] as const) {
  test("排队预检按已知字符和未完成问答占用的条数计算，条数 " + sample, async ({ page }) => {
    const emoji = sample === "表情"
    const count = emoji ? 3 : sample
    const first = emoji ? "😀😀" : "前项"
    const size = emoji ? 199998 : 199990
    const gate = latch()
    await page.route(responses, async route => {
      await gate.ready
      await route.fulfill(turn("responses", "任务已完成"))
    })
    await setup(page, 1280, "light", "")
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    await page.getByRole("spinbutton", { name: "上下文条数" }).fill(String(count))
    await button(page, "保存").click()
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "开始工作")
    const progress = page.getByRole("group", { name: "任务进度" })
    await expect(progress).toBeVisible()
    const input = page.locator("[data-chat-input]")
    await input.fill(first)
    await input.press("Control+Enter")
    await input.fill("乙".repeat(size))
    await expect(page.locator("[data-slot=context-display-trigger]")).toHaveAccessibleName("约 " + (count === 2 ? size : size + 2) + " / 200000 字符")
    await input.press("Control+Enter")
    const queue = page.locator("[data-slot=message-queue] li")
    await expect(queue).toHaveCount(2)
    await button(page, "编辑“" + first + "”").click()
    await page.getByRole("textbox", { name: "编辑排队消息" }).fill(emoji ? "四个汉字" : "甲".repeat(70000))
    await button(queue.first(), "保存").click()
    const warning = page.getByRole("alertdialog", { name: "上下文过长" })
    if (count === 3) {
      await expect(warning).toContainText(emoji ? "200002" : "269990")
      await button(warning, "取消").click()
      await button(queue.first(), "取消").click()
      await expect(queue.first()).toContainText(first)
    } else {
      await expect(warning).toHaveCount(0)
      await expect(queue.first()).toContainText("甲".repeat(70000))
    }
    await button(progress, "停止").click()
    gate.release()
  })
}

for (const protocol of ["responses", "chat"] as const) {
  test("进度询问默认关闭，只按点击发送状态，失败不影响任务或队列 " + protocol, async ({ page }) => {
    const gate = latch()
    const first = latch()
    const inquiries: string[] = []
    const calls: string[] = []
    await page.route(protocol === "chat" ? completions : responses, async route => {
      const raw = route.request().postData()!
      if (!JSON.parse(raw).stream) {
        inquiries.push(raw)
        if (inquiries.length === 1) return route.fulfill(turn(protocol, "正在核对 sk-browser-test"))
        return route.fulfill({ status: 503, json: { error: { message: "进度服务离线 sk-browser-test" } } })
      }
      calls.push(raw)
      if (calls.length === 1) await first.ready
      if (calls.length === 2) return route.fulfill(turn(protocol, [plan(), calculate]))
      if (calls.length === 3) await gate.ready
      return route.fulfill(turn(protocol, "常规答复" + calls.length))
    })
    await setup(page, protocol === "chat" ? 390 : 1280, "light", "")
    if (protocol === "chat") await useCompletions(page)
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "原文只发给主任务")
    await expect(button(page, "暂停任务")).toBeVisible()
    const askStatus = button(page, "请 AI 解释进度")
    await expect(askStatus).toHaveCount(0)
    first.release()
    await waitForSavedReply(page, "常规答复1")
    const settings = await general(page)
    await button(settings, "进度询问，停用").click()
    await page.getByRole("menuitemradio", { name: "开启" }).click()
    await expect(settings).toContainText("每次询问进度会额外调用一次模型，消耗额度。")
    await button(settings, "关闭").click()
    expect(await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.endsWith(":feature:statusAsk"))?.[1])).toBe("on")
    await ask(page, "不公开的任务原文")
    await expect.poll(() => calls.length).toBe(3)
    await expect(askStatus).toBeVisible()
    const pending = page.locator("[data-chat-input]")
    await pending.fill("下一条排队")
    await button(page, "排队作为下一问").click()
    await expect(button(page, "编辑“下一条排队”")).toBeVisible()
    expect(inquiries).toEqual([])
    await askStatus.click()
    await expect(page.getByText("正在核对 [已隐藏]", { exact: true })).toBeVisible()
    expect(inquiries).toHaveLength(1)
    const prompt = "只根据以下状态简述任务进度，不推测结果。\n" +
      JSON.stringify({ phase: "running", steps: ["running"], agents: [], calls: 2 })
    expect(JSON.parse(inquiries[0])).toEqual({ model: site.defaultModel, stream: false, store: false,
      [protocol === "chat" ? "messages" : "input"]: [{ role: "user", content: prompt }] })
    await askStatus.click()
    await expect(page.getByRole("alert").filter({ hasText: "进度服务离线" })).toHaveText("HTTP 503 进度服务离线 [已隐藏]")
    await shot(page, "BF/status-" + protocol)
    expect(calls).toHaveLength(3)
    gate.release()
    await waitForSavedReply(page, "常规答复4")
    await expect(askStatus).toHaveCount(0)
    await expect(page.getByText(/进度服务离线/)).toHaveCount(0)
    expect(calls[3]).toContain("下一条排队")
    expect(calls.join("")).not.toMatch(/进度服务离线|正在核对 /)
    expect(inquiries).toHaveLength(2)
  })
}

test.describe("站点禁用进度询问", () => {
  test.use({ features: { statusAsk: false } })
  test("通用设置不显示开关，任务没有入口或额外请求", async ({ page }) => {
    await setup(page, 1280, "light", "")
    const settings = await general(page)
    await expect(settings).not.toContainText("进度询问")
    await button(settings, "关闭").click()
    const gate = latch()
    let requests = 0
    await page.route(responses, async route => {
      requests++
      await gate.ready
      await route.fulfill(turn("responses", "仍可完成"))
    })
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "不额外询问")
    await expect(button(page, "暂停任务")).toBeVisible()
    await expect(button(page, "请 AI 解释进度")).toHaveCount(0)
    gate.release()
    await waitForSavedReply(page, "仍可完成")
    expect(requests).toBe(1)
  })
})
