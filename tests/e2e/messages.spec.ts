import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { checkWidth } from "./controls"
import { home, reply, site, test } from "./mock-api"

for (const width of [1280, 390]) {
  test(`${width} 像素下的消息、操作与对话截图`, async ({ page, api }) => {
    const mobile = width === 390
    await page.setViewportSize({ width, height: mobile ? 844 : 800 })
    await page.goto(home)
    const input = page.getByRole("textbox", { name: "输入问题" })
    await expect(page.getByRole("combobox")).toBeVisible()
    const turns = [
      ["给校园摄影展取个名字，想有一点春天的感觉。", "我会选 **《春天路过这里》**。\n\n这个名字像一句写在照片背面的话，适合用来串起校园里不同角落的春景。"],
      ["再短一点，四个字以内。", "**《春日一隅》**，适合一组从校园日常里捕捉细节的照片。"],
    ]
    for (const [question, answer] of turns) {
      api.reply = answer
      await input.fill(question)
      await input.press("Enter")
      await expect(page.locator('[data-role="assistant"]').last().locator(".aui-md"))
        .toHaveText(answer.replaceAll("**", ""))
    }
    await page.mouse.move(1, 1)
    const user = page.locator('[data-role="user"]').first()
    const assistant = page.locator('[data-role="assistant"]').first()
    const bubble = user.locator(":scope > div").filter({ hasText: turns[0][0] })
    const edit = user.getByRole("button", { name: "编辑", exact: true })
    await expect(edit).toHaveCount(mobile ? 1 : 0)
    await expect(user).toHaveCSS("max-width", "768px")
    await expect(assistant).toHaveCSS("max-width", "768px")
    await expect(assistant).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await expect(bubble).toHaveCSS("max-width", "70%")
    await expect(bubble).toHaveCSS("background-color", "rgb(13, 13, 13)")
    await expect(bubble).toHaveCSS("border-radius", "22px")
    await expect(page.locator(".chat-viewport")).toHaveCSS("row-gap", "32px")
    await expect(assistant.getByRole("button")).toHaveCount(3)
    for (const name of ["复制", "重新生成", "更多"]) {
      await expect(assistant.getByRole("button", { name, exact: true })).toHaveCSS("width", "32px")
    }
    await expect(page.getByText("NewChat-ui 也可能会犯错。请核查重要信息。")).toBeInViewport()
    await expect(page.getByRole("button", { name: /分享|点赞|点踩|语音|朗读|麦克风/ })).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    const area = (await user.boundingBox())!
    const own = (await bubble.boundingBox())!
    const answer = (await assistant.boundingBox())!
    expect(own.width).toBeLessThanOrEqual(area.width * 0.7 + 1)
    expect(own.x + own.width).toBeCloseTo(area.x + area.width, 0)
    expect(answer.x).toBeCloseTo(area.x, 0)
    expect(answer.y - area.y - area.height).toBeCloseTo(32, 0)
    await checkWidth(page)
    await page.screenshot({ path: `test-results/messages-${width}.png`, animations: "disabled" })
    if (!mobile) {
      await bubble.hover()
      await expect(edit).toBeVisible()
      expect((await assistant.boundingBox())!.y).toBeCloseTo(answer.y, 0)
      await page.mouse.move(1, 1)
      await expect(edit).toHaveCount(0)
      await user.focus()
      await expect(edit).toBeVisible()
      await page.keyboard.press("Tab")
      await expect(user.getByRole("button", { name: "复制" })).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(edit).toBeFocused()
      await input.focus()
      await expect(edit).toHaveCount(0)
    }
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(bubble).toHaveCSS("background-color", "rgb(236, 236, 236)")
    await page.screenshot({ path: `test-results/messages-dark-${width}.png`, animations: "disabled" })
    await assistant.getByRole("button", { name: "更多", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "导出为 Markdown" })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")
    if (!mobile) await bubble.hover()
    await edit.click()
    const editor = page.getByRole("textbox", { name: "编辑问题" })
    await expect(editor).toHaveValue(turns[0][0])
    await editor.fill("取消这次修改")
    await page.getByRole("button", { name: "取消", exact: true }).click()
    await expect(user).toContainText(turns[0][0])
    expect(api.chats).toHaveLength(2)
  })
}

test.describe("触屏横屏", () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } })
  test("没有鼠标也可以编辑和导出，输入框保持可见", async ({ page }) => {
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("整理实验报告")
    await box.press("Enter")
    await expect(page.getByText(reply)).toBeVisible()
    const user = page.locator('[data-role="user"]')
    await expect(user.getByRole("button", { name: "复制" })).toBeVisible()
    await user.getByRole("button", { name: "编辑", exact: true }).tap()
    const editor = page.getByRole("textbox", { name: "编辑问题" })
    await editor.fill("修改后的长问题\n".repeat(16))
    const send = page.getByRole("button", { name: "重新发送" })
    await send.tap()
    await expect(user).toContainText("修改后的长问题")
    await expect(page.getByText(reply)).toBeVisible()
    await page.getByRole("button", { name: "更多", exact: true }).tap()
    await expect(page.getByRole("menuitem", { name: "导出为 Markdown" })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")
    await expect(box).toBeInViewport({ ratio: 1 })
    await checkWidth(page)
  })
})

test("折叠思考、复制提问和回答，从更多菜单导出当前分支", async ({ page, api }, info) => {
  await page.addInitScript(() => {
    let copied = ""
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { copied = value },
      readText: async () => copied,
    } })
  })
  const reasoning = "这段思考只在展开时查看"
  const explanation = "第一版标题"
  await page.route(site.apiBase + "/v1/responses", route => {
    const body = [{ type: "response.reasoning_summary_text.delta", delta: reasoning },
      { type: "response.output_text.delta", delta: explanation }, { type: "response.completed" }]
      .map(delta => "data: " + JSON.stringify(delta) + "\n\n").join("")
    return route.fulfill({ contentType: "text/event-stream", body: body + "data: [DONE]\n\n" })
  }, { times: 1 })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("拟标题")
  await box.press("Enter")
  await expect(page.getByText(explanation)).toBeVisible()
  const toggle = page.getByRole("button", { name: "思考过程" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.click()
  await expect(page.getByText(reasoning)).toBeVisible()
  await page.screenshot({ path: info.outputPath("reasoning.png"), animations: "disabled" })
  await toggle.click()
  await expect(page.getByText(reasoning)).toBeHidden()
  const user = page.locator('[data-role="user"]')
  const assistant = page.locator('[data-role="assistant"]')
  for (const [row, value] of [[user, "拟标题"], [assistant, explanation]] as const) {
    await row.hover()
    await row.getByRole("button", { name: "复制", exact: true }).click()
    await expect(row.getByRole("button", { name: "已复制" })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value)
  }
  api.reply = "第二版标题"
  await assistant.getByRole("button", { name: "重新生成" }).click()
  await expect(assistant).toContainText(api.reply)
  await assistant.getByRole("button", { name: "上一个版本" }).click()
  await expect(assistant).toContainText(explanation)
  api.reply = "标题的补充说明"
  await box.fill("请解释")
  await box.press("Enter")
  await expect(page.getByText(api.reply)).toBeVisible()
  await assistant.first().getByRole("button", { name: "更多", exact: true }).click()
  const item = page.getByRole("menuitem", { name: "导出为 Markdown" })
  await expect(item).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath("export-menu.png"), animations: "disabled" })
  const downloaded = page.waitForEvent("download")
  await item.click()
  const file = await downloaded
  expect(file.suggestedFilename()).toMatch(/\.md$/)
  const exported = await text(await file.createReadStream())
  expect(exported).toContain("## 用户\n\n拟标题\n\n## 助手\n\n第一版标题")
  expect(exported).toContain("## 用户\n\n请解释\n\n## 助手\n\n标题的补充说明")
  expect(exported).not.toMatch(/第二版标题|这段思考|sk-browser-test/)
})

test("长对话可滚到底部，输入框和提示保持可见", async ({ page, api }) => {
  await page.setViewportSize({ width: 390, height: 680 })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const input = page.getByRole("textbox", { name: "输入问题" })
  api.reply = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段记录`).join("\n\n")
  await input.fill("列出记录")
  await input.press("Enter")
  const last = page.getByText("第 30 段记录", { exact: true })
  await expect(last).toBeInViewport()
  const scroll = page.getByRole("button", { name: "滚到底部" })
  await page.locator(".chat-viewport").evaluate(el => { el.scrollTop = 0 })
  await expect(scroll).toBeVisible()
  await expect(input).toBeInViewport({ ratio: 1 })
  await expect(page.getByText("NewChat-ui 也可能会犯错。请核查重要信息。")).toBeInViewport()
  await scroll.click()
  await expect(last).toBeInViewport()
  await expect(scroll).toBeHidden()
  await checkWidth(page)
})

async function mockSpeech(page: Page, supported = true) {
  const events: string[] = []
  await page.exposeFunction("reportSpeech", (event: string) => { events.push(event) })
  await page.addInitScript((supported) => {
    if (!supported) {
      for (const key of ["SpeechRecognition", "webkitSpeechRecognition", "speechSynthesis", "SpeechSynthesisUtterance"]) {
        Object.defineProperty(window, key, { value: undefined, configurable: true })
      }
      return
    }
    const report = (window as Window & { reportSpeech?: (event: string) => void }).reportSpeech!
    class Recognition extends EventTarget {
      lang = ""
      start() {
        report(`开始识别 ${this.lang}`)
        queueMicrotask(() => {
          this.dispatchEvent(new Event("start"))
          this.dispatchEvent(new Event("speechstart"))
          const results = [{ 0: { transcript: "口述的提问" }, isFinal: true }]
          this.dispatchEvent(Object.assign(new Event("result"), { results, resultIndex: 0 }))
        })
      }
      stop() {
        report("停止识别")
        this.dispatchEvent(new Event("end"))
      }
      abort() { this.stop() }
    }
    class Utterance extends EventTarget {
      text: string
      constructor(text: string) {
        super()
        this.text = text
      }
    }
    Object.defineProperties(window, {
      SpeechRecognition: { value: Recognition, configurable: true },
      webkitSpeechRecognition: { value: undefined, configurable: true },
      SpeechSynthesisUtterance: { value: Utterance, configurable: true },
      speechSynthesis: {
        configurable: true,
        value: {
          speak(utterance: Utterance) { report("朗读 " + utterance.text) },
          cancel() { report("停止朗读") },
        },
      },
    })
  }, supported)
  return events
}

test("语音输入和朗读按需启用，文字先进入草稿，语音模式仅提示暂未开放", async ({ page, api }) => {
  const events = await mockSpeech(page)
  const features = { dictation: true, readAloud: true, voiceMode: true }
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, features } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const input = page.getByRole("textbox", { name: "输入问题" })
  const dictate = page.getByRole("button", { name: "语音输入", exact: true })
  const voice = page.getByRole("button", { name: "语音模式" })
  await expect(dictate).toBeEnabled()
  await expect(voice).toBeDisabled()
  await expect(voice).toHaveAccessibleDescription("暂未开放")
  await voice.locator("..").hover()
  await expect(page.getByRole("tooltip")).toHaveText("暂未开放")
  expect(events).toEqual([])
  await dictate.click()
  await expect(input).toHaveValue("口述的提问")
  await expect(voice).toHaveCount(0)
  await expect.poll(() => events).toEqual(["开始识别 zh-CN"])
  await page.getByRole("button", { name: "停止语音输入" }).click()
  await expect.poll(() => events.at(-1)).toBe("停止识别")
  expect(api.chats).toHaveLength(0)
  await page.getByRole("button", { name: "发送", exact: true }).click()
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0]).input).toEqual([{ role: "user", content: "口述的提问" }])
  const speak = page.getByRole("button", { name: "朗读", exact: true })
  await expect(speak).toBeEnabled()
  await speak.click()
  await expect.poll(() => events.at(-1)).toBe("朗读 " + reply)
  await page.getByRole("button", { name: "停止朗读" }).click()
  await expect.poll(() => events.at(-1)).toBe("停止朗读")
  await expect(speak).toBeEnabled()
  await dictate.click()
  await expect(input).toHaveValue("口述的提问")
  await page.getByRole("button", { name: "新对话" }).click()
  await expect.poll(() => events.slice(-2)).toEqual(["开始识别 zh-CN", "停止识别"])
  await expect(input).toHaveValue("")
  await expect(voice).toBeDisabled()
  expect(api.chats).toHaveLength(1)
})

test("单独开启朗读时不显示输入语音按钮，切换会话停止朗读", async ({ page }) => {
  const events = await mockSpeech(page)
  const features = { readAloud: true }
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, features } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(page.getByRole("button", { name: /语音|麦克风/ })).toHaveCount(0)
  const input = page.getByRole("textbox", { name: "输入问题" })
  await input.fill("读一段话")
  await input.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  await page.getByRole("button", { name: "朗读", exact: true }).click()
  await expect.poll(() => events.at(-1)).toBe("朗读 " + reply)
  await page.getByRole("button", { name: "新对话" }).click()
  await expect.poll(() => events.at(-1)).toBe("停止朗读")
  await expect(page.getByRole("button", { name: /语音|麦克风|朗读/ })).toHaveCount(0)
})

for (const supported of [true, false]) {
  const reason = supported ? "站点默认关闭语音功能" : "开启语音功能但浏览器不支持"
  test(`${reason}时隐藏麦克风、语音模式和朗读`, async ({ page }) => {
    const events = await mockSpeech(page, supported)
    const speechButtons = page.getByRole("button", { name: /语音|朗读|麦克风/ })
    if (!supported) {
      const features = { dictation: true, readAloud: true }
      await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, features } }))
    }
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    await expect(speechButtons).toHaveCount(0)
    const input = page.getByRole("textbox", { name: "输入问题" })
    await input.fill("如何整理样本？")
    await input.press("Enter")
    await expect(page.getByText(reply)).toBeVisible()
    await expect(speechButtons).toHaveCount(0)
    await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled()
    expect(events).toEqual([])
  })
}
