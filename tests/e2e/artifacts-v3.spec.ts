import { expect, type Page } from "@playwright/test"
import { picture } from "../../src/test/office"
import { action, button, closeFile, download, edit, exportAll, history, openFile, panel, pick, restoreAll, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { reply, site, test, waitForSavedReply } from "./mock-api"
import { ask, call, completions, latch, plan, responses, setup, shot, turn, useCompletions } from "./task-fixtures"

const side = (page: Page) => page.getByRole("region", { name: "右侧栏" })

async function work(page: Page) {
  await page.getByRole("combobox").click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
}

async function general(page: Page) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  return selectCategory(page, "通用")
}

async function enableSummary(page: Page) {
  const settings = await general(page)
  await button(settings, "对话摘要，停用").click()
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await expect(settings).toContainText("每次生成或刷新摘要会额外调用一次模型，消耗额度。")
  await button(settings, "关闭").click()
}

const report = "观测报告.md"
const title = "核对田间测量"
const done = "核对完成"
for (const width of [1280, 390]) {
  test("仅桌面成功后自动打开首个，选中第二处重复段只替换原字节区间 " + width, async ({ page }) => {
    const text = "# 试验🌱\r\n\r\n测量结果\r\n\r\n保留段\r\n\r\n测量结果\r\n\r\n待核实🌿"
    const calls: string[] = []
    let id = ""
    await page.route(responses, route => {
      const body = route.request().postDataJSON()
      calls.push(route.request().postData()!)
      if (calls.length === 2) {
        const result = body.input.find((p: { type: string }) => p.type === "function_call_output")
        id = JSON.parse(JSON.parse(result.output).output).file_id
      }
      return route.fulfill(turn("responses", [
        [writeFile(report, "first", text), writeFile("读数.csv", "second", "列名\n3")], done,
        [call("write_file", "partial", { file_id: id, base_version: 1, content: "降雨 12 mm" })], "已改好",
      ][calls.length - 1]))
    })
    await setup(page, width, width === 1280 ? "light" : "dark", "")
    await work(page)
    await ask(page, title)
    await waitForSavedReply(page, done)
    if (width === 1280) {
      await expect(panel(page).getByRole("heading", { name: "试验🌱" })).toBeVisible()
      await expect(page.locator("[data-chat-input]")).toBeFocused()
      await shot(page, "BA/auto-1280")
      await action(page, "编辑").click()
    } else {
      await expect(panel(page)).toHaveCount(0)
      await openFile(page, report)
      await expect(panel(page)).toBeFocused()
    }
    await expect(edit(page)).toHaveValue(text.replaceAll("\r\n", "\n"))
    await edit(page).evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      const start = el.value.lastIndexOf("测量结果")
      el.setSelectionRange(start, start + 4)
    })
    await expect(action(page, "要求修改这里")).toBeVisible()
    await shot(page, "BA/selection-" + width)
    await action(page, "要求修改这里").click()
    await expect(panel(page).locator("blockquote")).toHaveText("测量结果")
    await expect(panel(page).getByPlaceholder("需要怎样修改？")).toHaveAccessibleDescription("测量结果")
    await panel(page).getByPlaceholder("需要怎样修改？").fill("改为实测值")
    await shot(page, "BA/revise-" + width)
    if (width === 390) {
      await page.evaluate(() => {
        const viewport = window.visualViewport!
        Object.defineProperties(viewport, { height: { configurable: true, value: 338 }, offsetTop: { configurable: true, value: 15 } })
        document.documentElement.style.setProperty("--safe-bottom", "24px")
        viewport.dispatchEvent(new Event("resize"))
      })
      await expect(panel(page)).toHaveCSS("top", "15px")
      await expect(panel(page)).toHaveCSS("height", "338px")
      const send = (await action(page, "发送修改要求").boundingBox())!
      expect(send.y + send.height).toBeLessThanOrEqual(338 + 15 - 24)
      await shot(page, "BA/revise-keyboard-390")
    }
    await action(page, "发送修改要求").click()
    await waitForSavedReply(page, "已改好")
    if (width === 390) await page.evaluate(() => {
      const viewport = window.visualViewport!
      Reflect.deleteProperty(viewport, "height")
      Reflect.deleteProperty(viewport, "offsetTop")
      document.documentElement.style.removeProperty("--safe-bottom")
      viewport.dispatchEvent(new Event("resize"))
    })
    const repo = await savedThreads(page, true)
    expect(repo.messages.at(-2).message.metadata.custom.partialRevision).toBe(true)
    expect(JSON.stringify(repo)).not.toMatch(/测量结果|"revision"/)
    expect(calls).toHaveLength(4)
    expect(calls[2]).toContain("测量结果")
    expect(calls[2]).toContain("改为实测值")
    expect(calls[2]).toContain("只输出替换该区间的新文本")
    expect(calls[2]).not.toMatch(/试验🌱|保留段|待核实|read_file|list_files|核对田间测量|核对完成/)
    await action(page, "加载最新版本 · v2").click()
    const expected = text.replace("测量结果\r\n\r\n待核实", "降雨 12 mm\r\n\r\n待核实")
    expect(await download(page, action(page, "下载编辑稿"), report)).toEqual(Buffer.from(expected))
    await edit(page).selectText()
    await action(page, "要求修改这里").click()
    await action(page, "取消").click()
    await expect(action(page, "要求修改这里")).toHaveCount(0)
    await edit(page).fill("尚未保存")
    await edit(page).selectText()
    await expect(action(page, "要求修改这里")).toHaveCount(0)
    await action(page, "放弃修改").click()
    await action(page, "放弃修改").click()
    await closeFile(page)
    await page.reload()
    if (width === 390) await button(page, "打开对话列表").click()
    await page.getByRole("navigation").getByText(title).click()
    await expect(page.getByText("已改好")).toBeVisible()
    await expect(button(page.locator("[data-role=assistant]").last(), "重新生成")).toHaveCount(0)
    await expect(button(page.locator("[data-role=user]").last(), "编辑")).toHaveCount(0)
    await expect(panel(page)).toHaveCount(0)
    expect(calls).toHaveLength(4)
  })
}

test("局部任务只回复文字或遇到 HTTP 错误，均不恢复为普通任务且需重新选区", async ({ page }) => {
  const calls: string[] = []
  const snippet = "仅在本次请求使用的段落"
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    if (calls.length === 4) return route.fulfill({ status: 500, json: { error: { message: "channel failure" } } })
    return route.fulfill(turn("responses", [[writeFile(report, "doc", snippet)], done, "改好了"][calls.length - 1]))
  })
  await setup(page, 1280, "light", "")
  await work(page)
  await ask(page, title)
  await waitForSavedReply(page, done)
  await action(page, "编辑").click()
  for (const detail of ["本次修改未生成新版本。", "HTTP 500 channel failure"]) {
    await edit(page).selectText()
    await action(page, "要求修改这里").click()
    await panel(page).getByPlaceholder("需要怎样修改？").fill("重写为一句话")
    await action(page, "发送修改要求").click()
    const failed = page.locator("[data-role=assistant]").last()
    await expect(failed).toContainText(detail)
    await expect(failed).toContainText("请回到成果工作区重新选择要修改的内容。")
    await expect(failed).not.toContainText("已完成")
    await expect(button(failed, "重新生成")).toHaveCount(0)
    await expect(button(failed, "重试")).toHaveCount(0)
    await expect(page.locator("[data-chat-input]")).toHaveValue("")
    await expect(history(page).locator("option")).toHaveCount(1)
    await expect(edit(page)).toHaveValue(snippet)
  }
  await expect.poll(async () => (await savedThreads(page, true)).messages.at(-1).message.status.reason).toBe("error")
  const repo = await savedThreads(page, true)
  expect(JSON.stringify(repo)).not.toContain(snippet)
  expect(repo.messages.at(-1).message.content[0].data).toMatchObject({ partial: true, phase: "failed" })
  expect(calls).toHaveLength(4)
  expect(calls[3]).toContain(snippet)
  expect(calls[3]).not.toMatch(/改好了|核对田间测量|read_file|list_files/)
  await shot(page, "BA/revision-failure-1280")
  await page.reload()
  await page.getByRole("navigation").getByText(title).click()
  const failed = page.locator("[data-role=assistant]").last()
  await expect(failed).toContainText("请回到成果工作区重新选择要修改的内容。")
  await expect(button(failed, "重新生成")).toHaveCount(0)
  await expect(button(failed, "重试")).toHaveCount(0)
  await expect(button(page.locator("[data-role=assistant]").first(), "重新生成")).toBeVisible()
  expect(calls).toHaveLength(4)
})

test("局部任务已写入新版本后总结报错，提示核对已保存内容且不重发", async ({ page }) => {
  let n = 0
  let id = ""
  await page.route(responses, route => {
    n++
    if (n === 2) {
      const output = route.request().postDataJSON().input.find((p: { type: string }) => p.type === "function_call_output")
      id = JSON.parse(JSON.parse(output.output).output).file_id
    }
    if (n === 4) return route.fulfill({ status: 500, json: { error: { message: "summary failed sk-private" } } })
    return route.fulfill(turn("responses", [[writeFile(report, "doc", "原文")], done,
      [call("write_file", "change", { file_id: id, base_version: 1, content: "已修订" })]][n - 1]))
  })
  await setup(page, 1280, "light", "")
  await work(page)
  await ask(page, title)
  await waitForSavedReply(page, done)
  await action(page, "编辑").click()
  await edit(page).selectText()
  await action(page, "要求修改这里").click()
  await panel(page).getByPlaceholder("需要怎样修改？").fill("改写")
  await action(page, "发送修改要求").click()
  const failure = page.locator("[data-role=assistant]").last()
  await expect(failure).toContainText("HTTP 500 summary failed [已隐藏]")
  await expect(failure).toContainText("新版本已保存，请在成果工作区核对。")
  await expect(failure).not.toContainText(/重新选择|sk-private/)
  await expect(button(failure, "重新生成")).toHaveCount(0)
  await expect(button(failure, "重试")).toHaveCount(0)
  await expect(page.locator("[data-chat-input]")).toHaveValue("")
  await action(page, "加载最新版本 · v2").click()
  await expect(edit(page)).toHaveValue("已修订")
  await expect(history(page).locator("option")).toHaveCount(2)
  await shot(page, "BA/revision-saved-1280")
  expect(n).toBe(4)
})

test("关闭自动打开后仍可手动访问，已有未保存编辑不被新任务替换", async ({ page }) => {
  let n = 0
  await page.route(responses, route => route.fulfill(turn("responses", [
    [writeFile(report, "one", "正文")], done, [writeFile("新成果.md", "two", "新内容")], "第二次完成",
  ][n++])))
  await setup(page, 1280, "dark", "")
  const settings = await general(page)
  await button(settings, "自动打开成果，开启").click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await button(settings, "关闭").click()
  await work(page)
  await ask(page, title)
  await waitForSavedReply(page, done)
  await expect(panel(page)).toHaveCount(0)
  await openFile(page, report)
  await edit(page).fill("未保存的文字")
  await general(page)
  await button(settings, "自动打开成果，停用").click()
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await button(settings, "关闭").click()
  await ask(page, "再生成一份")
  await waitForSavedReply(page, "第二次完成")
  await expect(edit(page)).toHaveValue("未保存的文字")
  await action(page, "关闭工作区").click()
  await action(page, "放弃修改").click()
  await expect(panel(page)).toHaveCount(0)
})

test("在其他会话完成的任务及未完成计划不自动打开", async ({ page }) => {
  const wait = latch()
  let n = 0
  await page.route(responses, async route => {
    const step = n++
    if (step === 1) await wait.ready
    await route.fulfill(turn("responses", [[writeFile(report, "one", "# 后台")], done,
      [plan(), writeFile("未完成.md", "two", "任务未完成")], "缺一项"][step]))
  })
  await setup(page, 1280, "light", "")
  await work(page)
  await ask(page, title)
  await expect.poll(() => n).toBe(2)
  await button(page, "新对话").click()
  await expect(page.getByText("我们从哪里开始？")).toBeVisible()
  wait.release()
  await waitForSavedReply(page, done)
  await expect(panel(page)).toHaveCount(0)
  await page.getByRole("navigation").getByText(title).click()
  await expect(page.getByText(done)).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await ask(page, "新任务")
  await waitForSavedReply(page, "缺一项")
  await expect(panel(page)).toHaveCount(0)
})

async function savedThreads(page: Page, messages = false) {
  return page.evaluate(async messages => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval").objectStore("keyval")
      const key = (await read(store.getAllKeys())).find(k => messages ? String(k).includes(":messages:") : String(k).endsWith(":threads"))
      return key ? JSON.parse(await read(store.get(key))) : []
    } finally { db.close() }
  }, messages)
}

for (const protocol of ["responses", "chat"] as const) {
  test("摘要默认关闭，只按点击发送本分支可见内容，刷新不覆盖元数据 " + protocol, async ({ page }) => {
    const calls: string[] = []
    const pending = latch()
    await page.route(protocol === "chat" ? completions : responses, async route => {
      const raw = route.request().postData()!
      calls.push(raw)
      const n = calls.length
      if (n === 5) await pending.ready
      if (n === 6) return route.fulfill({ status: 429, json: { error: { message: "channel limit sk-hidden" } } })
      const value = ["弃用回答", "有效回答", "1. 初次摘要 sk-summary", "新消息", "2. 刷新摘要"][n - 1]
      if (n === 2 && protocol === "responses") {
        const body = [{ type: "response.reasoning_summary_text.delta", delta: "思考过程不发送" },
          { type: "response.output_text.delta", delta: value }, { type: "response.completed" }]
          .map(event => "data: " + JSON.stringify(event) + "\n\n").join("")
        return route.fulfill({ contentType: "text/event-stream", body })
      }
      return route.fulfill(turn(protocol, value))
    })
    await setup(page, 1280, protocol === "responses" ? "light" : "dark", "")
    if (protocol === "chat") await useCompletions(page)
    await pick(page, ["私有附件.txt", "附件正文不能带入"])
    await ask(page, "我的问题 sk-test-user")
    await waitForSavedReply(page, "弃用回答")
    await button(page, "右侧栏").click()
    await expect(side(page)).toBeVisible()
    await expect(side(page).getByText("对话摘要")).toHaveCount(0)
    expect(calls).toHaveLength(1)
    await enableSummary(page)
    await expect(button(side(page), "生成摘要")).toBeVisible()
    await button(page, "重新生成").click()
    await waitForSavedReply(page, "有效回答")
    expect(calls).toHaveLength(2)
    await button(side(page), "生成摘要").click()
    await expect(side(page).locator('[aria-live="polite"]')).toHaveText("1. 初次摘要 [已隐藏]")
    expect(calls).toHaveLength(3)
    expect(JSON.parse(calls[2])).toMatchObject({ model: site.defaultModel, stream: false, store: false })
    expect(calls[2]).toContain("用 5 条以内要点总结目标、已完成、待办")
    expect(calls[2]).toContain("我的问题")
    expect(calls[2]).toContain("有效回答")
    expect(calls[2]).not.toMatch(/弃用回答|思考过程不发送|私有附件|附件正文不能带入|sk-test-user|sk-browser-test|system/)
    await ask(page, "补充材料")
    await waitForSavedReply(page, "新消息")
    await expect(side(page)).toContainText("有新内容，可刷新")
    expect(calls).toHaveLength(4)
    await shot(page, "BA/summary-" + protocol)
    await button(side(page), "刷新").click()
    await expect(button(side(page), "正在生成摘要…")).toBeDisabled()
    expect(calls).toHaveLength(5)
    expect(calls[4]).toContain("新消息")
    await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
    pending.release()
    await expect(side(page)).toContainText("2. 刷新摘要")
    await expect(side(page)).not.toContainText("有新内容，可刷新")
    await expect.poll(() => savedThreads(page)).toMatchObject([{ custom: {
      lastMessageAt: expect.any(Number), mode: "code", summary: { text: "2. 刷新摘要", messageId: expect.any(String) },
    } }])
    await button(side(page), "刷新").click()
    await expect(side(page).getByRole("alert")).toContainText("HTTP 429 channel limit [已隐藏]")
    await expect(side(page)).not.toContainText("sk-hidden")
    await page.reload()
    await page.getByRole("navigation").getByText(/我的问题/).click()
    await expect(side(page)).toContainText("2. 刷新摘要")
    expect(calls).toHaveLength(6)
  })
}

test("摘要显示本分支引文和文件标签，清除引用标记，HTTP 200 异常给出具体原因", async ({ page }) => {
  const calls: string[] = []
  const cited = "第一轮回答\ue200cite\ue202turn0search1\ue201"
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    if (calls.length === 3) return route.fulfill({ status: 200, body: "不可解析的响应 sk-upstream" })
    if (calls.length === 4) return route.fulfill({ status: 200, json: { output: [] } })
    return route.fulfill(turn("responses", calls.length === 1 ? cited : "第二轮回答"))
  })
  await setup(page, 1280, "light", "")
  await ask(page, "开始")
  await waitForSavedReply(page, cited)
  await page.getByText("第一轮回答", { exact: true }).selectText()
  await button(page, "引用并追问").click()
  await ask(page, ":nwafu-file[报告.txt] 展开")
  await waitForSavedReply(page, "第二轮回答")
  await enableSummary(page)
  await button(page, "右侧栏").click()
  await button(side(page), "生成摘要").click()
  await expect(side(page).getByRole("alert")).toHaveText("无法解析服务返回的数据。 HTTP 200")
  const prompt = JSON.parse(calls[2]).input[0].content
  const context = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1))
  expect(context.slice(1)).toEqual([{ role: "assistant", content: "第一轮回答" },
    { role: "user", content: "> 第一轮回答\n\n@报告.txt 展开" }, { role: "assistant", content: "第二轮回答" }])
  await button(side(page), "生成摘要").click()
  await expect(side(page).getByRole("alert")).toHaveText("无法生成摘要。 HTTP 200")
  expect(calls).toHaveLength(4)
})

test("摘要请求期间切换会话不串写，临时聊天的摘要和手动成果只保留在本页", async ({ page }) => {
  const wait = latch()
  let n = 0
  await page.route(responses, async route => {
    const step = ++n
    if (step === 2) await wait.ready
    await route.fulfill(turn("responses", ["第一份回复", "迟到摘要", "第二份回复", "临时答复", "临时摘要"][step - 1]))
  })
  await setup(page, 1280, "light", "")
  await enableSummary(page)
  await ask(page, "首个会话")
  await waitForSavedReply(page, "第一份回复")
  await button(page, "右侧栏").click()
  await button(side(page), "生成摘要").click()
  await expect.poll(() => n).toBe(2)
  await button(page, "新对话").click()
  await ask(page, "另一个会话")
  await waitForSavedReply(page, "第二份回复")
  wait.release()
  await expect(button(side(page), "生成摘要")).toBeVisible()
  await expect(side(page)).not.toContainText("迟到摘要")
  await button(page, "临时聊天").click()
  await ask(page, "临时提问")
  await expect(page.getByText("临时答复")).toBeVisible()
  await button(side(page), "生成摘要").click()
  await expect(side(page)).toContainText("临时摘要")
  await button(side(page), "新建").click()
  await page.getByRole("menuitem", { name: "文档" }).click()
  await edit(page).fill("临时文件正文")
  await action(page, "保存修改").click()
  await expect(history(page)).toHaveValue("2")
  await closeFile(page)
  await expect(side(page)).toContainText("临时摘要")
  await button(page, "退出临时聊天").click()
  await expect(page.getByText("第二份回复")).toBeVisible()
  await expect(side(page)).not.toContainText("临时摘要")
  const saved = await savedThreads(page)
  expect(saved).toHaveLength(2)
  expect(JSON.stringify(saved)).not.toMatch(/临时|迟到摘要/)
  expect(JSON.stringify(await exportAll(page))).not.toContain("临时文件正文")
  expect(n).toBe(5)
})

test("摘要 401 显示脱敏说明并使当前登录失效", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await ask(page, "授权检查")
  await waitForSavedReply(page, reply)
  await enableSummary(page)
  await button(page, "右侧栏").click()
  await page.route(responses, route => route.fulfill({ status: 401, json: { error: { message: "access expired sk-hidden" } } }))
  await button(side(page), "生成摘要").click()
  await expect(page.getByText(/HTTP 401.*access expired/).first()).toBeVisible()
  await expect(page.getByText(/sk-hidden/)).toHaveCount(0)
  await expect(button(page, "登录").first()).toBeVisible()
})

test.describe("站点开关", () => {
  test.use({ features: { summary: false, autoOpen: false } })
  test("不显示站点停用的设置或摘要，手动访问成果不受影响", async ({ page }) => {
    let n = 0
    await page.route(responses, route => route.fulfill(turn("responses", n++ ? done : [writeFile(report, "id", "文章")])))
    await setup(page, 1280, "light", "")
    const settings = await general(page)
    await expect(settings.getByText(/自动打开成果|对话摘要/)).toHaveCount(0)
    await button(settings, "关闭").click()
    await work(page)
    await ask(page, title)
    await waitForSavedReply(page, done)
    await expect(panel(page)).toHaveCount(0)
    await button(page, "右侧栏").click()
    await expect(side(page).getByText("对话摘要")).toHaveCount(0)
    await button(side(page), "打开 " + report).click()
    await expect(edit(page)).toHaveValue("文章")
    expect(n).toBe(2)
  })
})

for (const width of [1280, 390]) {
  test("新建文档与表格均可编辑、保存、下载、刷新和备份重开 " + width, async ({ page, api }) => {
    await setup(page, width, width === 1280 ? "dark" : "light", "")
    await ask(page, title)
    await waitForSavedReply(page, reply)
    await button(page, "右侧栏").click()
    const files = [
      ["文档", "未命名文档.md", "# 报告\n\n待办"],
      ["表格", "未命名表格.csv", "姓名,记录次数\n小王,3"],
      ["文档", "未命名文档 2.md", "第二份"],
    ]
    for (const [kind, name, text] of files) {
      await button(side(page), "新建").click()
      if (kind === "表格") await shot(page, "BA/new-" + width)
      await page.getByRole("menuitem", { name: kind, exact: true }).click()
      await expect(edit(page)).toHaveValue("")
      await expect(panel(page)).toContainText(name)
      await edit(page).fill(text)
      await action(page, "保存修改").click()
      await expect(history(page)).toHaveValue("2")
      expect((await download(page, action(page, "下载编辑稿"), name)).toString()).toBe((kind === "表格" ? "\ufeff" : "") + text)
      await closeFile(page)
      await expect(button(side(page), "打开 " + name)).toHaveCount(1)
    }
    await shot(page, "BA/outputs-" + width)
    await page.reload()
    if (width === 390) await button(page, "打开对话列表").click()
    await page.getByRole("navigation").getByText(title).click()
    if (width === 390) await button(page, "右侧栏").click()
    for (const [, name, text] of files) {
      await button(side(page), "打开 " + name).click()
      await expect(edit(page)).toHaveValue(text)
      await closeFile(page)
    }
    expect(api.chats).toHaveLength(1)
    if (width === 1280) {
      const backup = await exportAll(page)
      const conversation = backup.conversations[0]
      expect(conversation.artifacts).toHaveLength(files.length)
      for (const [, name, text] of files) {
        expect(conversation.artifacts).toContainEqual(expect.objectContaining({ name,
          messageId: conversation.headId, versions: [
            expect.objectContaining({ by: "user", text: "" }), expect.objectContaining({ text, base: 1 }),
          ] }))
      }
      await restoreAll(page, backup)
      await page.reload()
      await page.getByRole("navigation").getByText(title).first().click()
      await button(side(page), "打开 未命名表格.csv").click()
      await expect(edit(page)).toHaveValue(files[1][2])
      await closeFile(page)
      await button(page, "重新生成").click()
      await expect(button(page, "上一个版本")).toBeVisible()
      await expect(side(page).locator("[data-slot=artifact-card]")).toHaveCount(0)
      await button(page, "上一个版本").click()
      await expect(side(page).locator("[data-slot=artifact-card]")).toHaveCount(files.length)
    }
  })
}

for (const width of [1280, 390]) {
  test("HTML 预览仅静态内容，切回源码可保留编辑，打印 Markdown 仅含本地内容 " + width, async ({ page, baseURL, api }) => {
    if (width === 390) {
      await page.route(baseURL + "/", async route => {
        const response = await route.fetch()
        await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy":
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; worker-src 'self'; connect-src 'self' " +
          new URL(responses).origin + "; frame-src 'none'; base-uri 'none'; form-action 'self'" } })
      })
    }
    const html = '<h1>Field trial</h1><style>h1{color:green}</style><script>top.open("https://bad.example")</script>' +
      '<img src="/probe" onerror="alert(1)"><img src="https://bad.example"><iframe src="/probe"></iframe><a href="/probe">Link</a>'
    const seen: string[] = []
    page.on("request", req => { if (/bad\.example|\/probe/.test(req.url())) seen.push(req.url()) })
    await page.addInitScript(() => {
      const append = Node.prototype.appendChild
      Node.prototype.appendChild = function<T extends Node>(this: Node, node: T): T {
        const result = append.call(this, node) as T
        if (node instanceof HTMLIFrameElement && node.contentWindow && node.getAttribute("aria-hidden") === "true") {
          node.contentWindow.print = () => {
            const doc = node.contentDocument!
            document.documentElement.dataset.printed = JSON.stringify({
              html: doc.documentElement.outerHTML, heading: doc.querySelector("h1")?.textContent,
              images: Array.from(doc.images, img => [img.naturalWidth, img.naturalHeight]),
              formula: doc.querySelector("math mfrac")?.getBoundingClientRect().width,
              copies: [...doc.querySelectorAll(".katex-html")].filter(el => el.getClientRects().length).length,
              plain: doc.querySelector("pre")?.textContent,
              unsafe: doc.querySelectorAll("link,script,iframe,[onerror],[href],img:not([src^='data:image/'])").length,
            })
          }
        }
        return result
      }
    })
    let n = 0
    await page.route(responses, route => route.fulfill(turn("responses", n++ ? done :
      [writeFile("index.html", "html", html), writeFile(report, "doc", "初始报告"), writeFile("原稿.tsv", "text", "# 列名\t**原值**\n  1\t2")])))
    await setup(page, width, width === 1280 ? "light" : "dark", "")
    await work(page)
    await ask(page, title)
    await waitForSavedReply(page, done)
    if (width === 390) {
      await openFile(page, "index.html")
      await action(page, "预览").click()
    }
    const frame = panel(page).locator("iframe")
    const preview = page.frameLocator("iframe[title=静态预览]")
    await expect(preview.locator("h1")).toHaveText("Field trial")
    await expect(preview.locator("h1")).toHaveCSS("color", "rgb(0, 128, 0)")
    await expect(frame).toHaveAttribute("sandbox", "")
    await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer")
    const src = await frame.getAttribute("srcdoc")
    expect(src).toContain("script-src 'none'")
    expect(src).not.toMatch(/bad\.example|probe|<script|onerror|sk-browser-test/)
    await shot(page, "BA/html-" + width)
    await action(page, "源码").click()
    await expect(edit(page)).toHaveValue(html)
    const changed = "<h1>Changed</h1><p>sk-browser-test Bearer mock-secret</p>"
    await edit(page).fill(changed)
    await action(page, "预览").click()
    await expect(preview.locator("h1")).toHaveText("Changed")
    await expect(preview.locator("p")).toHaveText("[已隐藏] Bearer [已隐藏]")
    expect(await frame.getAttribute("srcdoc")).not.toMatch(/sk-browser-test|mock-secret/)
    await action(page, "源码").click()
    await expect(edit(page)).toHaveValue(changed)
    await action(page, "关闭工作区").click()
    await action(page, "放弃修改").click()
    await openFile(page, report)
    await edit(page).fill("# 试验报告\n\n**正文** sk-browser-test\n\n[来源](https://bad.example/link)\n" +
      "![外部图片](https://bad.example/image)\n" + (width === 1280 ? "![同源探针](/probe)" : "") +
      "\n\n" + picture + "\n\n$\\frac{1}{2}$\n\n![非白名单](data:image/svg+xml;base64,PHN2Zz4=)" +
      "\n\n![受损图片的替代文字](data:image/png;base64,YmFk)" +
      "\n\n<script>window.open(1)</script>")
    if (width === 390) {
      await action(page, "预览").click()
      await expect(panel(page).getByRole("heading", { name: "试验报告" })).toBeVisible()
    }
    expect(api.requests.filter(p => /\/pdf-.*\.js/.test(p))).toEqual([])
    await action(page, "下载").click()
    await expect(page.getByRole("menu")).toContainText("在系统打印对话框中选择")
    await shot(page, "BA/pdf-" + width)
    await expect(page.locator("html")).not.toHaveAttribute("data-printed", /.+/)
    await page.getByRole("menuitem", { name: "PDF", exact: true }).click()
    await expect(page.locator("html")).toHaveAttribute("data-printed", /试验报告/)
    const printed = JSON.parse((await page.locator("html").getAttribute("data-printed"))!)
    expect(printed).toMatchObject({ heading: "试验报告", unsafe: 0, images: [[24, 16]], copies: 0 })
    expect(printed.formula).toBeGreaterThan(0)
    expect(printed.html).toContain("受损图片的替代文字")
    expect(printed.html).not.toContain("data:image/png;base64,YmFk")
    expect(printed.html).toContain("正文")
    expect(printed.html).not.toMatch(/bad\.example|\/probe|<script|sk-browser-test|Authorization|window.open|image\/svg/)
    await expect(page.locator("iframe")).toHaveCount(0)
    await action(page, "关闭工作区").click()
    await action(page, "放弃修改").click()
    await openFile(page, "原稿.tsv")
    await action(page, "下载").click()
    await page.getByRole("menuitem", { name: "PDF", exact: true }).click()
    await expect(page.locator("html")).toHaveAttribute("data-printed", /原值/)
    expect(JSON.parse((await page.locator("html").getAttribute("data-printed"))!)).toMatchObject({
      plain: "# 列名\t**原值**\n  1\t2", unsafe: 0,
    })
    expect(seen).toEqual([])
    expect(n).toBe(2)
  })
}

test("已写入成果后取消任务不会自动打开，仍能在消息里手动打开", async ({ page }) => {
  const hold = latch()
  let n = 0
  await page.route(responses, async route => {
    if (n++ === 0) return route.fulfill(turn("responses", [writeFile(report, "write", "保留的初稿")]))
    await hold.ready
    await route.fulfill(turn("responses", done))
  })
  await setup(page, 1280, "light", "")
  await work(page)
  await ask(page, title)
  await expect.poll(() => n).toBe(2)
  await button(page, "全部停止").click()
  hold.release()
  await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await openFile(page, report)
  await expect(edit(page)).toHaveValue("保留的初稿")
})

for (const width of [1280, 390]) {
  test("English summary, new document and revision controls " + width, async ({ page }) => {
    let n = 0
    await page.route(responses, route => route.fulfill(turn("responses",
      ++n === 1 ? "I recorded the field notes." : "Review the rainfall totals.")))
    await setup(page, width, width === 1280 ? "dark" : "light", "")
    await enableSummary(page)
    const settings = await general(page)
    await button(settings, "语言，简体中文").click()
    await page.getByRole("menuitemradio", { name: "English" }).click()
    await button(page.getByRole("dialog"), "Close").click()
    await ask(page, "Review measurements")
    await waitForSavedReply(page, "I recorded the field notes.")
    await button(page, "Side panel").click()
    const region = page.getByRole("region", { name: "Side panel" })
    await button(region, "Generate summary").click()
    await expect(region).toContainText("Review the rainfall totals.")
    await button(region, "New").click()
    await expect(page.getByRole("menuitem", { name: "Spreadsheet" })).toBeVisible()
    await shot(page, "BA/en-summary-" + width)
    await page.getByRole("menuitem", { name: "Document" }).click()
    const area = page.getByRole("region", { name: "File workspace" })
    const field = area.getByRole("textbox", { name: "Draft", exact: true })
    await field.fill("Field trial\nMeasured rainfall")
    await button(area, "Save changes").click()
    await expect(area.getByRole("combobox", { name: "Version history" })).toHaveValue("2")
    await field.selectText()
    await button(area, "Revise selection").click()
    await expect(button(area, "Send revision request")).toBeDisabled()
    await shot(page, "BA/en-revision-" + width)
    await button(area, "Cancel").click()
    await button(area, "Download").click()
    await expect(page.getByRole("menu")).toContainText("Choose “Save as PDF”")
    expect(n).toBe(2)
  })
}
