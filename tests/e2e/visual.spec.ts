import { expect, type Request } from "@playwright/test"
import { png } from "../../src/test/office"
import { button, closeFile, edit, exportAll, pick, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { embeddedChat, home, site, test, useContainerPolicy, waitForSavedReply } from "./mock-api"
import { ask, calculate, call, completions, join, latch, responses, setup, shot, spawn, turn, useCompletions } from "./task-fixtures"

const chart = JSON.stringify({ type: "bar", title: "Field trial", x: ["2024", "2025", "2026"],
  series: [{ name: "Wheat", data: [28, 44, 38] }, { name: "Corn", data: [52, 42, 59] }] })
const block = (language: string, text: string) => "```" + language + "\n" + text + "\n```"

for (const deployment of ["nginx", "docker"]) {
  test(deployment + " 双层隔离、来源权限、尺寸、查看源码和重跑", async ({ page, api, baseURL }) => {
    api.widgetBlocks = []
    if (deployment === "docker") {
      await useContainerPolicy(page, baseURL!)
      await page.addInitScript(() => { if (window === top) localStorage.setItem("new-api-chat:language", "en") })
    }
    const documents: string[] = []
    const attempts: Request[] = []
    const requests: string[] = []
    await page.route("https://widget-probe.example.test/**", route => {
      requests.push(route.request().url())
      return route.abort()
    })
    page.on("request", request => {
      if (request.resourceType() === "document") documents.push(request.url().split("#")[0])
      if (request.url().includes("widget-probe")) attempts.push(request)
    })
    const main = page.waitForResponse(r => r.url() === baseURL + "/")
    await setup(page, deployment === "docker" ? 390 : 1280, deployment === "docker" ? "dark" : "light", "")
    expect((await main).headers()["content-security-policy"]).toContain("script-src 'self' 'wasm-unsafe-eval';")
    await page.evaluate(() => {
      document.cookie = "private=only-parent"
      window.addEventListener("message", event => {
        if (event.data?.probe) document.documentElement.dataset.probe = JSON.stringify(event.data.probe)
      })
    })
    const widget = `<link rel="dns-prefetch" href="//localhost">
<link rel="prefetch" href="https://widget-probe.example.test/prefetch">
<button onclick="this.textContent='Edited'">Start</button>
<p style="height:155px">sk-browser-test Bearer other-secret https://example.test/?token=secret-value {"access_token":"widget-private"}</p>
<img src="https://widget-probe.example.test/pixel">
<button onclick="location.href='https://widget-probe.example.test/navigation'">Navigate</button>
<script>
(async () => {
  const probe = ["RTCPeerConnection", "webkitRTCPeerConnection"].map(name =>
    typeof window[name] === "undefined" && !Reflect.set(window, name, class {}) && !Reflect.deleteProperty(window, name))
  for (const action of [
    () => parent.document, () => top.document, () => localStorage, () => document.cookie,
    () => fetch("https://widget-probe.example.test/fetch")
  ]) {
    try { await action(); probe.push("allowed") } catch (e) { probe.push(e.name) }
  }
  top.postMessage({ probe }, "*")
})()
</script>`
    api.reply = block("chart", chart) + "\n\n" + block("html-widget", widget)
    const relay = page.waitForResponse(r => r.url() === baseURL + "/widget.html")
    await ask(page, "Render the table and widget")
    const headers = (await relay).headers()
    expect(headers["x-dns-prefetch-control"]).toBe("off")
    const csp = headers["content-security-policy"]
    for (const rule of ["default-src 'none'", "script-src 'unsafe-inline'", "frame-src 'none'", "connect-src 'none'", "sandbox allow-scripts"])
      expect(csp).toContain(rule)
    expect(csp).not.toMatch(/allow-same-origin|unsafe-eval/)
    const outer = page.locator("[data-slot=web-preview] iframe")
    const inner = outer.contentFrame().locator("iframe")
    for (const frame of [outer, inner]) await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
    await expect(inner).toHaveAttribute("title", "交互小工具 / Interactive widget")
    const srcdoc = await inner.getAttribute("srcdoc")
    expect(srcdoc).toContain('http-equiv="X-DNS-Prefetch-Control" content="off"')
    expect(srcdoc).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"/)
    expect(srcdoc).not.toMatch(/sk-browser-test|other-secret|secret-value|widget-private/)
    await expect(page.locator("html")).toHaveAttribute("data-probe",
      JSON.stringify([true, true, "SecurityError", "SecurityError", "SecurityError", "SecurityError", "TypeError"]))
    await expect.poll(async () => Number(await outer.getAttribute("height"))).toBeGreaterThan(155)
    const height = await outer.getAttribute("height")
    await page.evaluate(() => window.postMessage(17, "*"))
    await inner.contentFrame().locator("body").evaluate(() => {
      parent.postMessage("301", "*")
      parent.postMessage({ height: 303 }, "*")
      parent.postMessage(Infinity, "*")
      top!.postMessage(580, "*")
    })
    await expect(page.getByRole("img", { name: "Field trial" })).toBeVisible()
    const child = inner.contentFrame()
    await child.getByText("Start").click()
    await expect(child.getByText("Edited")).toBeVisible()
    expect(await outer.getAttribute("height")).toBe(height)
    await shot(page, "BC/widget-" + deployment)
    await page.getByRole("button", { name: /查看源码|View source/ }).click()
    await expect(page.locator("pre")).toContainText("<button onclick")
    await page.getByRole("button", { name: /重新运行|Run again/ }).click()
    await expect(child.getByText("Start")).toBeVisible()
    await child.getByText("Navigate").click()
    await expect.poll(() => api.widgetBlocks!.some(m => m.includes("frame-src 'none'"))).toBe(true)
    expect(api.widgetBlocks.some(m => m.includes("img-src data:"))).toBe(true)
    expect(api.widgetBlocks.some(m => m.includes("connect-src 'none'"))).toBe(true)
    expect(api.widgetBlocks.some(m => m.includes("prefetch") && m.includes("default-src 'none'"))).toBe(true)
    for (const error of api.widgetBlocks) expect(error).toMatch(/default-src 'none'|frame-src 'none'|img-src data:|connect-src 'none'|Fetch API cannot load/)
    expect(attempts.map(r => [r.resourceType(), new URL(r.url()).pathname, r.failure()?.errorText])).toEqual([
      ["other", "/prefetch", "csp"], ["image", "/pixel", "csp"], ["other", "/prefetch", "csp"], ["image", "/pixel", "csp"],
    ])
    expect(requests).toEqual([])
    expect(documents).toEqual([baseURL + "/", baseURL + "/widget.html", baseURL + "/widget.html"])
    expect(api.chats).toHaveLength(1)
  })
}

test("控制台可以嵌入聊天并使用小工具，不能直接向中继页提交内容", async ({ page, api }) => {
  const embed = new URL("/embed", site.loginUrl).href
  await page.route(embed, route => route.fulfill({
    contentType: "text/html",
    body: `<iframe id="chat" width="800" height="700" src="${embeddedChat}${home}"></iframe>
      <iframe id="direct" src="${embeddedChat}/widget.html" onload="this.contentWindow.postMessage('拒绝外站内容','*')"></iframe>`,
  }))
  api.reply = block("html-widget", `<button onclick="this.textContent='正常'">试用</button>`)
  await page.goto(embed)
  const chat = page.frameLocator("#chat")
  await chat.locator("[data-chat-input]").fill("控制台嵌入")
  await chat.locator("[data-chat-input]").press("Enter")
  const tool = chat.frameLocator("[data-slot=web-preview] iframe").frameLocator("iframe")
  await tool.getByText("试用").click()
  await expect(tool.getByText("正常")).toBeVisible()
  const direct = page.frameLocator("#direct").locator("iframe")
  await expect(direct).toHaveCount(1)
  expect(await direct.getAttribute("srcdoc")).toBeNull()
})

test("只在完成的回答正文运行小工具，关闭后保留图表和小工具原文", async ({ page, api }) => {
  await setup(page, 1280, "dark", "")
  const text = block("html-widget", "<button>正文</button>")
  const answer = block("chart", chart) + "\n\n" + block("chart", "{bad}") + "\n\n" + text
  await page.route(responses, route => route.fulfill({ json: { output: [
    { type: "reasoning", summary: [{ type: "summary_text", text: block("html-widget", "<button>思考</button>") }] },
    { type: "message", content: [{ type: "output_text", text: answer }] },
  ] } }))
  await ask(page, block("html-widget", "<button>用户</button>"))
  await expect(page.locator("[data-slot=web-preview] iframe")).toHaveCount(1)
  await expect(page.getByText("图表数据格式错误")).toBeVisible()
  await expect(page.getByText("{bad}")).toBeVisible()
  await button(page, "思考过程").click()
  await expect(page.getByText("<button>思考</button>")).toBeVisible()
  await expect(page.locator("iframe")).toHaveCount(1)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  await button(settings, "图表和交互小工具，开启").click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await button(settings, "关闭").click()
  await expect(page.locator("iframe, [data-slot=chart]")).toHaveCount(0)
  await expect(page.getByText(chart)).toBeVisible()
  await expect(page.getByText("<button>正文</button>")).toBeVisible()
  expect(api.requests.filter(path => path === "/widget.html")).toHaveLength(1)
})

const search = (term: string) => call("web_run", "web-" + term, { search_query: [{ q: term }] })
const chapters = ["气候", "产量"]
const plan = (done: number) => call("update_plan", "plan-" + done, { steps: chapters.map((title, i) => ({
  id: "s" + i, title, status: i < done ? "completed" : i === done ? "in_progress" : "pending",
  resultCallId: i < done ? "part-" + i : "",
})) })
const report = "# 研究报告\n## 气候\n气温 [1]\n## 产量\n产量 [2]\n\n[1] https://example.test/0\n[2] https://example.test/1"

for (const protocol of ["responses", "chat"] as const) test.describe(protocol + " 研究", () => {
  test.use({ features: { autoOpen: false } })
  const mobile = protocol === "chat"
  for (const split of [false, true]) test((split ? "跨轮" : "同轮") + "按章更新、主任务与两项分工检索、报告带来源，下一轮恢复", async ({ page }) => {
    const gate = latch()
    const main: string[] = []
    const children: string[] = []
    const queries: string[] = []
    const first = [plan(0), spawn("气候", "part-0")]
    const second = [spawn("产量", "part-1"), call("wait_agent", "first", { agent_ids: ["A1"] })]
    const turns = [
      [search("主题")],
      ...(split ? [first, second] : [[...first, ...second]]),
      [plan(1), join], [plan(2), writeFile("研究报告.md", "report", report)],
      "已交付研究报告", "下一轮只回答",
    ]
    await page.route(site.apiBase + "/v1/alpha/search", route => {
      const raw = route.request().postData()!
      const term = [...chapters, "主题"].find(word => raw.includes(word))!
      queries.push(term)
      return route.fulfill({ json: { output: term + "资料", results: [{ title: term + "来源", url: "https://example.test/" + chapters.indexOf(term) }] } })
    })
    await page.route(mobile ? completions : responses, async route => {
      const raw = route.request().postData()!
      const { input, messages } = JSON.parse(raw)
      const items = input ?? messages
      if (items[0].content.includes("只读子智能体")) {
        const title = items[1].content
        const first = !children.some(request => request.includes(title))
        children.push(raw)
        if (title === "产量" && first) await gate.ready
        return route.fulfill(turn(protocol, first ? [search(title)] : title + "已核实"))
      }
      main.push(raw)
      await route.fulfill(turn(protocol, turns.shift()!))
    })
    await setup(page, mobile ? 390 : 1280, mobile ? "dark" : "light", "")
    if (mobile) {
      await useCompletions(page)
      await button(page, "临时聊天").click()
      await page.locator("[data-chat-input]").fill("/research")
      await page.getByRole("option", { name: /深度研究.*分工检索/ }).click()
    } else {
      const menu = await openComposerMenu(page)
      if (!split) await shot(page, "BC/menu")
      await menu.getByRole("menuitemcheckbox", { name: /深度研究.*分工检索/ }).click()
      await expect(menu).toBeHidden()
    }
    await expect(button(page, "取消深度研究")).toHaveAccessibleDescription("分工检索")
    await expect(button(page, "取消深度研究")).toHaveAttribute("aria-pressed", "true")
    const checked = (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: /深度研究/ })
    await expect(checked).toBeChecked()
    await checked.press("Escape")
    await expect(checked).toBeHidden()
    expect(main).toEqual([])
    await ask(page, "分析试验")
    const activity = page.locator("[data-slot=run-activity]")
    await expect(activity).toContainText("已完成 1/2 章")
    await expect(button(page, "取消深度研究")).toHaveCount(0)
    await activity.getByRole("button").first().click()
    const progress = activity.locator("[data-slot=research-report]")
    await expect(progress.locator("li")).toHaveText(["气候已完成", "产量执行中"])
    if (!split) await shot(page, "BC/research-" + protocol)
    gate.release()
    await expect(page.getByText("已交付研究报告", { exact: true })).toBeVisible()
    await expect(activity).toContainText("已完成 2/2 章")
    await expect(activity).not.toContainText("已完成 · 已完成")
    await expect(activity).not.toContainText("还有 1 步未完成")
    expect(main).toHaveLength(split ? 6 : 5)
    expect(children).toHaveLength(4)
    expect(queries).toEqual(["主题", "气候", "产量"])
    expect(main[0]).toContain("用户明确要求分工检索")
    for (const raw of [main[0], ...chapters.map(title => children.find(raw => raw.includes(title))!)]) {
      const { tools, tool_choice, store } = JSON.parse(raw)
      expect(tools).toHaveLength(1)
      expect((tools[0].function ?? tools[0]).name).toBe("web_run")
      expect(tool_choice).toEqual(mobile ? { type: "function", function: { name: "web_run" } } : "required")
      expect(store).toBe(false)
    }
    if (mobile) await button(page, "右侧栏").click()
    const side = page.getByRole("region", { name: "右侧栏" })
    await expect(side.getByRole("link")).toHaveCount(3)
    for (const [i, title] of chapters.entries()) await expect(side.getByRole("link", { name: new RegExp(title + "来源") }))
      .toHaveAttribute("href", "https://example.test/" + i)
    if (!split) await shot(page, "BC/sources-" + protocol)
    await button(side, "打开 研究报告.md").click()
    await expect(edit(page)).toHaveValue(report)
    await closeFile(page)
    await button(side, "关闭右侧栏").click()
    await ask(page, "再问一次")
    await expect(page.getByText("下一轮只回答")).toBeVisible()
    expect(main).toHaveLength(split ? 7 : 6)
    expect(main.at(-1)).not.toMatch(/tool_choice|update_plan|spawn_agent|chart 代码块|深度研究/)
  })
})

test("取消、编程优先和切换草稿都不把研究带入普通请求", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  const input = page.locator("[data-chat-input]")
  await input.fill("/research")
  await page.getByRole("option", { name: /深度研究/ }).click()
  await button(page, "取消深度研究").click()
  await ask(page, "普通提问")
  await waitForSavedReply(page, api.reply)
  expect(api.chats[0]).not.toMatch(/update_plan|tool_choice|深度研究/)
  await input.fill("/research")
  await page.getByRole("option", { name: /深度研究/ }).click()
  await input.fill("/code")
  await page.getByRole("option", { name: /编程/ }).click()
  await expect(button(page, "取消深度研究")).toHaveCount(0)
  await input.fill("/")
  await expect(page.getByRole("option", { name: /深度研究/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await pick(page, ["test.js", "const a = 42"])
  await ask(page, "检查文件")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(api.chats[1]).toContain("propose_change")
  expect(api.chats[1]).not.toMatch(/深度研究|chart 代码块|tool_choice/)
})

for (const mobile of [false, true]) test.describe(mobile ? "触屏" : "鼠标", () => {
  test.use({ hasTouch: mobile, features: { imagePreview: false } })
  test("反向框选生成原尺寸 PNG，原图、新图和草稿保留，失败不重发", async ({ page }) => {
    const editRequests: Request[] = []
    const chatRequests: string[] = []
    const original = await page.evaluate(() => {
      const canvas = document.createElement("canvas")
      canvas.width = 640
      canvas.height = 400
      const ctx = canvas.getContext("2d")!
      const gradient = ctx.createLinearGradient(0, 0, 0, 400)
      gradient.addColorStop(0, "#34498b")
      gradient.addColorStop(1, "#fc9e60")
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, 640, 400)
      ctx.fillStyle = "#ffda94"
      ctx.beginPath()
      ctx.arc(320, 200, 70, 0, Math.PI * 2)
      ctx.fill()
      return canvas.toDataURL().split(",")[1]
    })
    const images = [png, original]
    await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: images.shift() }] } }))
    await page.route(site.apiBase + "/v1/images/edits", route => {
      editRequests.push(route.request())
      return route.fulfill(editRequests.length === 1 ? { json: { data: [{ b64_json: png }] } }
        : { status: 422, json: { error: { message: "选区超出界限 sk-test-hidden" } } })
    })
    await page.route(responses, route => {
      chatRequests.push(route.request().postData()!)
      return route.fulfill(turn("responses", chatRequests.length === 1
        ? ["草地", "夕阳"].map((prompt, i) => call("generate_image", "generate" + i, { prompt, count: 2 })) : "两张图已生成"))
    })
    await setup(page, mobile ? 390 : 1280, mobile ? "dark" : "light", "")
    await ask(page, "画两张风景")
    await waitForSavedReply(page, "两张图已生成")
    const input = page.locator("[data-chat-input]")
    await input.fill("保留这份草稿")
    const pictures = page.locator("[data-role=assistant] .aui-image-zoom-trigger img")
    await expect(pictures).toHaveCount(2)
    const files = page.getByRole("dialog", { name: "资料库" })
    for (let i = 0; i < 2; i++) {
      if (!mobile && i === 0) {
        await button(page, "资料库").click()
        const thumbnails = files.locator(".aui-image-zoom-trigger img")
        await expect(thumbnails).toHaveCount(2)
        await thumbnails.nth(await thumbnails.first().getAttribute("src") === "data:image/png;base64," + original ? 0 : 1).click()
      } else await pictures.nth(1).click()
      await button(page, "编辑区域").click()
      const canvas = page.locator('canvas[aria-label="编辑区域"]')
      const submit = button(page, "局部重画")
      await expect(submit).toBeDisabled()
      await expect(canvas).toBeFocused()
      const rect = (await canvas.boundingBox())!
      const from = { x: rect.x + rect.width * .75, y: rect.y + rect.height * .75 }
      const to = { x: rect.x + rect.width * .25, y: rect.y + rect.height * .25 }
      if (mobile) {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] })
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] })
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await cdp.detach()
      } else {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 3 })
        await page.mouse.up()
      }
      const prompt = page.getByRole("textbox", { name: "描述要做的修改" })
      await prompt.fill("把落日改成月亮")
      await expect(submit).toBeEnabled()
      if (!mobile && i === 1) {
        const other = await page.context().newPage()
        await setup(other, 1280, "light", "")
        await (await openComposerMenu(other)).getByRole("menuitem", { name: "对话设置" }).click()
        const settings = await selectCategory(other, "模型")
        const toggle = settings.getByRole("switch", { name: "图像生成" })
        await toggle.click()
        await expect(canvas).toHaveCount(0)
        await toggle.click()
        await expect(canvas).toBeVisible()
        await other.close()
        await prompt.fill("把落日改成月亮")
        await expect(submit).toBeDisabled()
        await canvas.press("ArrowRight")
        await canvas.press("Shift+ArrowLeft")
        await canvas.press("ArrowDown")
        await expect(page.getByText("左上角 160, 101，宽 319，高 200")).toBeAttached()
        await expect(submit).toBeEnabled()
        expect(await prompt.evaluate(input => {
          const event = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })
          input.dispatchEvent(event)
          return event.defaultPrevented
        })).toBe(true)
        await prompt.dispatchEvent("keydown", { key: "Escape", isComposing: true })
        await expect(prompt).toHaveValue("把落日改成月亮")
        expect(editRequests).toHaveLength(1)
      }
      if (!i) await shot(page, mobile ? "BC/mask-touch" : "BC/mask-desktop")
      await submit.click()
      await expect(files).toHaveCount(0)
      if (i === 0) {
        await expect(pictures).toHaveCount(3)
        await expect(pictures.nth(1)).toHaveAttribute("src", "data:image/png;base64," + original)
        await expect(pictures.nth(2)).toHaveAttribute("src", "data:image/png;base64," + png)
        await expect(button(page.locator("[data-role=assistant]").last(), "重新生成")).toHaveCount(0)
      } else {
        const failure = page.locator("[data-role=assistant]").last()
        await expect(failure).toContainText("HTTP 422")
        await expect(failure).toContainText("选区超出界限 [已隐藏]")
        await expect(failure).toContainText("请回到图片预览重新框选区域。")
        await expect(button(failure, "重试")).toHaveCount(0)
        await expect(pictures).toHaveCount(3)
      }
      await expect(input).toHaveValue("保留这份草稿")
      expect(editRequests).toHaveLength(i + 1)
      const req = editRequests[i]
      expect(req.headers().authorization).toBe("Bearer sk-browser-test")
      const type = req.headers()["content-type"]
      expect(type).toContain("multipart/form-data; boundary=")
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": type } }).formData()
      expect([...form.keys()]).toEqual(["model", "prompt", "image", "mask"])
      expect(form.get("model")).toBe(site.imageModel)
      expect(form.get("prompt")).toBe("把落日改成月亮")
      const image = form.get("image") as File
      const mask = form.get("mask") as File
      expect([image.name, image.type, mask.name, mask.type]).toEqual(["image.png", "image/png", "mask.png", "image/png"])
      expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(original)
      const pixels = await page.evaluate(async b64 => {
        const image = new Image()
        image.src = "data:image/png;base64," + b64
        await image.decode()
        const canvas = document.createElement("canvas")
        canvas.width = image.width
        canvas.height = image.height
        const ctx = canvas.getContext("2d")!
        ctx.drawImage(image, 0, 0)
        return [image.width, image.height, ...[[320, 200], [162, 102], [477, 297], [20, 20], [150, 200], [320, 305]]
          .map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3])]
      }, Buffer.from(await mask.arrayBuffer()).toString("base64"))
      expect(pixels).toEqual([640, 400, 0, 0, 0, 255, 255, 255])
    }
    expect(chatRequests).toHaveLength(2)
    if (!mobile) {
      const backup = JSON.stringify(await exportAll(page))
      expect(backup).toContain(original)
      expect(backup).toContain(png)
      expect(backup).not.toMatch(/"mask"|imageEdit|sk-test-hidden/)
    }
  })
})

test.describe("关闭分工和图表", () => {
  test.use({ features: { agents: false, widgets: false, autoOpen: false } })
  test("研究作为新任务排队，单独检索且不影响后续轻度消息和草稿", async ({ page }) => {
    const gate = latch()
    const calls: string[] = []
    const turns = ["首轮已完成", [search("主题")], ...chapters.map((term, i) => [plan(i), { ...search(term), call_id: "part-" + i }]),
      [plan(2), writeFile("调查.md", "file", report)], "调查已完成", "队列已结束"]
    const queries: string[] = []
    await page.route(site.apiBase + "/v1/alpha/search", route => {
      const term = route.request().postDataJSON().commands.search_query[0].q
      queries.push(term)
      return route.fulfill({ json: {
        output: "资料", results: [{ title: "出处", url: "https://example.test/" + chapters.indexOf(term) }],
      } })
    })
    await page.route(responses, async route => {
      calls.push(route.request().postData()!)
      if (calls.length === 1) await gate.ready
      await route.fulfill(turn("responses", turns.shift()!))
    })
    await setup(page, 1280, "light", "")
    const input = page.locator("[data-chat-input]")
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await ask(page, "先算一下")
    await expect(button(page, "暂停任务")).toBeVisible()
    await page.getByRole("combobox").click()
    await page.getByRole("radio", { name: "轻度", exact: true }).click()
    await page.keyboard.press("Escape")
    await input.fill("/research")
    await page.getByRole("option", { name: /深度研究.*分章检索/ }).click()
    await input.fill("调查产量")
    await expect(button(page, "补充当前任务")).toHaveCount(0)
    await input.press("Enter")
    await expect(button(page, "编辑“调查产量”")).toBeVisible()
    await expect(button(page, "取消深度研究")).toHaveCount(0)
    await input.fill("普通问题")
    await button(page, "排队作为下一问").click()
    await input.fill("保留草稿")
    gate.release()
    await expect(page.getByText("队列已结束", { exact: true })).toBeVisible()
    await expect(input).toHaveValue("保留草稿")
    expect(calls).toHaveLength(7)
    expect(queries).toEqual(["主题", "气候", "产量"])
    await expect(page.getByRole("button", { name: /^已完成 2\/2 章/ })).toBeVisible()
    expect(calls[0]).not.toContain("深度研究")
    expect(calls[1]).toContain("由你逐章联网检索")
    expect(JSON.parse(calls[1]).tool_choice).toBe("required")
    expect(calls[2]).toContain("write_file")
    expect(calls.join("")).not.toMatch(/spawn_agent|chart 代码块/)
    expect(calls[6]).not.toMatch(/深度研究|tool_choice|update_plan/)
  })
})

test("图表和小工具模块离线保留原文，仍可继续对话", async ({ page, api }) => {
  const missing: string[] = []
  await page.route(/\/assets\/(?:chart|widget)-block-[^/]+\.js$/, route => {
    missing.push(route.request().url())
    return route.abort()
  })
  await setup(page, 1280, "light", "")
  api.reply = block("chart", chart) + "\n\n" + block("html-widget", "<button>小工具</button>")
  await ask(page, "离线")
  await expect.poll(() => missing.length).toBe(2)
  await expect(page.getByText(chart)).toBeVisible()
  await expect(page.getByText("<button>小工具</button>")).toBeVisible()
  await expect(page.locator("iframe, [data-slot=chart]")).toHaveCount(0)
  api.reply = "对话仍可用"
  await ask(page, "下一轮")
  await expect(page.getByText(api.reply)).toBeVisible()
})

test.describe("研究历史", () => {
  test.use({ features: { agents: false, autoOpen: false } })
  for (const local of [false, true]) test("研究失败恢复提问，输入框直接发送保留附件并" + (local ? "只用新选的本机工具" : "回到普通对话"), async ({ page }) => {
    const calls: string[] = []
    await page.route(responses, route => {
      calls.push(route.request().postData()!)
      if (calls.length === 1) return route.fulfill({ status: 503, json: { error: { message: "暂不可用" } } })
      return route.fulfill(turn("responses", local && calls.length === 2 ? [calculate] : "再次发送成功"))
    })
    await setup(page, 1280, "light", "")
    const input = page.locator("[data-chat-input]")
    await pick(page, ["测量.txt", "试验附件数据"])
    await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: /深度研究/ }).click()
    await ask(page, "分析测量值")
    await expect(page.locator("[data-role=assistant]")).toContainText("HTTP 503")
    await expect(input).toHaveValue("分析测量值")
    await expect(button(page, "取消深度研究")).toHaveCount(0)
    if (local) await (await openComposerMenu(page)).getByRole("menuitem", { name: "本机工具" }).click()
    await input.press("Enter")
    await waitForSavedReply(page, "再次发送成功")
    expect(calls).toHaveLength(local ? 3 : 2)
    expect(calls[0]).toContain("用户选择了深度研究")
    expect(calls.slice(1).join("")).not.toMatch(/深度研究|update_plan|spawn_agent/)
    expect(calls[1].match(/试验附件数据/g)).toHaveLength(1)
    expect(calls[1].match(/分析测量值/g)).toHaveLength(1)
    if (local) expect(JSON.parse(calls[1])).toMatchObject({ tool_choice: "required", tools: [{ name: "calculate" }, { name: "count_text" }] })
    expect(JSON.parse(calls.at(-1)!)).not.toHaveProperty("tool_choice")
    await expect(page.locator("[data-role=user]")).toHaveCount(1)
    await expect(button(page, "关闭本机工具")).toHaveCount(0)
    await expect(input).toHaveValue("")
  })

  test("重新生成、编辑和重试仅保留原问题的研究设置", async ({ page }) => {
    const calls: string[] = []
    let research = 0
    const results = ["检索一", "检索二", "失败", "补三"]
    const turns: (string | ReturnType<typeof call>[])[] = []
    await page.route(site.apiBase + "/v1/alpha/search", route => route.fulfill({ json: {
      output: "统计资料", results: [{ title: "出处", url: "https://example.test/0" }],
    } }))
    await page.route(responses, route => {
      const raw = route.request().postData()!
      calls.push(raw)
      if (raw.includes("用户选择了深度研究") && JSON.parse(raw).tool_choice) {
        research++
        const result = results[research - 1]
        if (result === "失败") return route.fulfill({ status: 503, json: { error: { message: "暂不可用" } } })
        turns.push([search("资料")], [call("update_plan", "p", { steps: [
          { id: "s", title: "气候", status: "completed", resultCallId: "web-资料" },
        ] }), writeFile(result + ".md", "save", "# 气候\n气温 [1]\n[1] 出处 https://example.test/0")], result)
      }
      return route.fulfill(turn("responses", turns.shift() ?? "普通回复"))
    })
    await setup(page, 1280, "light", "")
    const input = page.locator("[data-chat-input]")
    await input.fill("/research")
    await page.getByRole("option", { name: /分章检索/ }).click()
    await ask(page, "试验数据")
    await waitForSavedReply(page, "检索一")
    await input.fill("继续保留此草稿")
    const assistant = page.locator("[data-role=assistant]").last()
    await button(assistant, "重新生成").click()
    await waitForSavedReply(page, "检索二")
    await expect(input).toHaveValue("继续保留此草稿")
    const question = page.locator("[data-role=user]").last()
    await question.hover()
    await button(question, "编辑").click()
    await page.getByRole("textbox", { name: "编辑问题" }).fill("改后的数据")
    await button(page, "重新发送").click()
    await expect(assistant).toContainText("HTTP 503")
    await button(assistant, "重试").click()
    await waitForSavedReply(page, "补三")
    expect(research).toBe(4)
    for (const i of [0, 3, 6, 7]) expect(JSON.parse(calls[i])).toMatchObject({ tool_choice: "required", tools: [{ name: "web_run" }] })
    expect(calls[7]).toContain("改后的数据")
    await ask(page, "普通问题")
    await waitForSavedReply(page, "普通回复")
    await input.fill("/research")
    await page.getByRole("option", { name: /分章检索/ }).click()
    await input.fill("新的研究草稿")
    await button(assistant, "重新生成").click()
    await expect(assistant).toContainText("2/2")
    await expect(input).toHaveValue("新的研究草稿")
    await expect(button(page, "取消深度研究")).toBeVisible()
    await expect.poll(() => calls.length).toBe(12)
    expect(calls.slice(-2).join("")).not.toMatch(/深度研究|tool_choice|update_plan/)
  })
})

test("英文研究未完成时按单章提示，不把缺失的引用标为成功", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
  const calls = [
    [search("Evidence")],
    [call("update_plan", "sections", { steps: [{ id: "s", title: "Review", status: "in_progress", resultCallId: "" }] }),
      writeFile("review.md", "save", "# Review\nNo evidence")],
    "Review saved",
  ]
  await page.route(site.apiBase + "/v1/alpha/search", route => route.fulfill({ json: {
    output: "Evidence", results: [{ title: "Source", url: "https://example.test/0" }],
  } }))
  await page.route(responses, route => route.fulfill(turn("responses", calls.shift()!)))
  await setup(page, 390, "light", "")
  await page.locator("[data-chat-input]").fill("/research")
  await page.getByRole("option", { name: /Deep research/ }).click()
  await ask(page, "Test")
  const activity = page.locator("[data-slot=run-activity]")
  await expect(page.getByText(/lacks numbered citations/)).toBeVisible()
  await expect(activity).toContainText("Completed 0/1 section")
  await expect(activity).toContainText("1 section unfinished")
  await expect(activity).not.toContainText("0/1 sections")
  await shot(page, "BC/research-incomplete-en")
})
