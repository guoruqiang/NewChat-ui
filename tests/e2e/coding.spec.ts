import { mkdir, writeFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import JSZip from "jszip"
import { test, waitForSavedReply } from "./mock-api"
import { openComposerMenu, selectCategory } from "./controls"
import { ask, call, completions, join, latch, messagesOf, responses, setup, shot, spawn, turn, useCompletions } from "./task-fixtures"
import { action, button, closeFile, download, exportAll, openFile, panel, pick, restoreAll } from "./artifact-fixtures"

test.use({ features: { unified: false, autoOpen: false } })

const html = [
  '<!doctype html><html lang="zh"><head><link rel="stylesheet" href="./layout.css"></head>',
  '<body><main class="container"><h1>田间观测</h1><p>本周降雨 16 毫米</p></main></body></html>',
].join("\n")
const proposedHtml = html.replace("田间观测", "改动后的标题")
const css = [
  "body { margin: 0; background: #f4f6f5; color: #183c31; font: 16px system-ui; }",
  ".container { width: 860px; margin: 0 auto; padding: 24px; background: white; }",
].join("\n")
const fixed = css.replace("width: 860px;", "box-sizing: border-box; width: 100%; max-width: 860px;") +
  "\n@media (max-width: 480px) { .container { padding: 16px; } }"
const prompt = "修复这个网页在手机上的横向溢出"
const done = "固定宽度和内边距会造成横向溢出。建议保留原有标题，仅采纳 CSS 修订。"
const propose = (id: string, content: string) => call("propose_change", "edit-" + id, { file_id: id, base_version: 1, content })
const diff = (page: Page) => panel(page).locator("[data-slot=reviewable-diff]")
const item = (page: Page, name: string) => panel(page).getByRole("group", { name: "文件树" }).getByRole("button").filter({ hasText: name })
const frame = (page: Page) => page.frameLocator("iframe[title=静态预览]")

for (const [protocol, width] of [["responses", 1280], ["chat", 390]] as const) {
  test("编程模式没有附件也能写代码和运行，追问可新建文件，附上文件后仍逐份审查 " + protocol, async ({ page }) => {
    const bodies: string[] = []
    const script = "for i in range(1, 10): print(i * 9)"
    const replies = ["```python\n" + script + "\n```", [call("write_file", "save", { name: "table.py", content: script })], "已存成文件",
      [propose("F1", fixed)], done]
    await page.route(protocol === "chat" ? completions : responses, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn(protocol, replies[bodies.length - 1]))
    })
    await setup(page, width, "light", "编程")
    if (protocol === "chat") await useCompletions(page)
    await ask(page, "写一个99乘法表的python代码")
    const runner = page.locator("[data-slot=code-runner]")
    await button(runner, "运行").click()
    await expect(runner).toContainText("81", { timeout: 15_000 })
    await expect(page.getByRole("alert")).toHaveCount(0)
    await ask(page, "存成文件")
    await waitForSavedReply(page, "已存成文件")
    await expect(page.getByText("代码 · 版本 1")).toBeVisible()
    await shot(page, "BM/create-" + protocol)
    expect(bodies[1]).toContain("write_file")
    expect(bodies[1]).not.toContain("propose_change")
    await pick(page, ["layout.css", css])
    await ask(page, prompt)
    await waitForSavedReply(page, done)
    expect(bodies[3]).toContain("propose_change")
    await expect(page.getByText("查看文件修改")).toBeVisible()
  })
}

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  const protocol = color === "light" ? "responses" : "chat"
  test("编程示例 · HTML 保持不变、只接受 CSS、预览、下载和刷新 " + protocol + width, async ({ page }) => {
    const hold = latch()
    const main: string[] = []
    const children: string[] = []
    const replies = [
      [spawn("阅读 HTML", "read", ["F1"]), spawn("审查 CSS", "check", ["F2"]), join],
      [propose("F1", proposedHtml), propose("F2", fixed)], done,
    ]
    await page.route(protocol === "chat" ? completions : responses, async route => {
      const raw = route.request().postData()!
      const body = JSON.parse(raw)
      const input = messagesOf(body)
      if (input[0].content.includes("只读子智能体")) {
        children.push(raw)
        await hold.ready
        return route.fulfill(turn(protocol, input[1].content === "阅读 HTML" ? "主容器使用 container 类" : "容器固定宽度 860px"))
      }
      main.push(raw)
      return route.fulfill(turn(protocol, replies[main.length - 1]))
    })
    await setup(page, width, color, "编程")
    if (protocol === "chat") await useCompletions(page)
    await pick(page, ["index.html", html], ["layout.css", css])
    await ask(page, prompt)
    await expect.poll(() => children.length).toBe(2)
    expect(children.find(s => s.includes("阅读 HTML"))).not.toContain("860px")
    expect(children.find(s => s.includes("审查 CSS"))).not.toContain("田间观测")
    expect(children.join()).not.toMatch(/propose_change|write_file|spawn_agent/)
    expect(main).toHaveLength(1)
    expect(main[0]).toContain("propose_change")
    expect(main[0]).not.toContain("write_file")
    hold.release()
    await waitForSavedReply(page, done)
    expect(main[1]).toContain("容器固定宽度 860px")
    await expect(page.getByText("代码和测试均未运行。")).toBeVisible()
    await openFile(page, "index.html")
    await expect(diff(page)).toContainText("改动后的标题")
    await expect(diff(page)).toContainText("田间观测")
    await expect(action(page, "下载已接受的修改")).toBeDisabled()
    await expect(diff(page)).toContainText("待核对 2 个文件")
    const suffix = "-" + width + "-" + color
    await shot(page, "AU/html" + suffix)
    await action(page, "放弃 index.html").click()
    await expect(item(page, "index.html")).toContainText("已放弃")
    await item(page, "layout.css").click()
    await expect(diff(page)).toContainText("max-width: 860px")
    await expect(diff(page)).toContainText("待核对 1 个文件")
    await action(page, "接受 layout.css").press("Enter")
    await expect(item(page, "layout.css")).toContainText("已接受")
    await action(page, "撤销 layout.css 的决定").click()
    await expect(item(page, "layout.css")).toContainText("待审查")
    await action(page, "静态预览").click()
    await expect(frame(page).locator("h1")).toHaveText("田间观测")
    await expect.poll(() => frame(page).locator("html").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
    await action(page, "显示差异").click()
    await action(page, "接受 layout.css").click()
    await expect(item(page, "layout.css")).toContainText("已接受")
    await expect(diff(page)).toContainText("已接受 1/2 个文件")
    await expect(diff(page)).toContainText("全部已审查")
    await shot(page, "AU/accepted" + suffix)
    await action(page, "静态预览").click()
    const view = frame(page)
    await expect(view.locator("h1")).toHaveText("田间观测")
    await expect(view.locator(".container")).toHaveCSS("box-sizing", "border-box")
    expect(await view.locator("html").evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true)
    if (width === 390) await expect(view.locator(".container")).toHaveCSS("padding-left", "16px")
    await expect(panel(page).locator("iframe")).toHaveAttribute("sandbox", "")
    await shot(page, "AU/preview" + suffix)
    const single = await download(page, action(page, "下载当前文件"), "layout.css")
    expect(single.toString()).toBe(fixed)
    const accepted = await download(page, action(page, "下载已接受的修改"), "已接受的修改.zip")
    const zip = await JSZip.loadAsync(accepted, { checkCRC32: true })
    expect(Object.keys(zip.files)).toEqual(["layout.css"])
    expect(await zip.file("layout.css")!.async("string")).toBe(fixed)
    const all = await download(page, action(page, "下载全部副本"), "代码副本.zip")
    const both = await JSZip.loadAsync(all)
    expect(Object.keys(both.files)).toEqual(["index.html", "layout.css"])
    expect(await both.file("index.html")!.async("string")).toBe(html)
    expect(await both.file("layout.css")!.async("string")).toBe(fixed)
    if (width === 1280 && color === "light") {
      await mkdir("test-results/AU/files", { recursive: true })
      await writeFile("test-results/AU/files/已接受的修改.zip", accepted)
      await writeFile("test-results/AU/files/代码副本.zip", all)
    }
    await page.reload()
    if (width === 390) await button(page, "打开对话列表").click()
    await button(page.getByRole("navigation"), prompt).click()
    await expect(button(page, "返回聊天")).toHaveText("编程")
    await openFile(page, "layout.css")
    await expect(item(page, "layout.css")).toContainText("已接受")
    await expect(item(page, "index.html")).toContainText("已放弃")
    await shot(page, "AU/restored" + suffix)
    await closeFile(page)
    if (width === 390) await button(page, "打开对话列表").click()
    await button(page, "资料库").click()
    const library = page.getByRole("dialog", { name: "资料库" })
    expect((await download(page, button(library, "下载原件 index.html"), "index.html")).toString()).toBe(html)
    expect((await download(page, button(library, "下载原件 layout.css"), "layout.css")).toString()).toBe(css)
    expect(main).toHaveLength(3)
  })
}

for (const policy of ["static", "docker"]) test("静态预览无脚本、外部请求、跨域读取或弹窗 " + policy, async ({ page, context, baseURL }) => {
  // Docker 默认不允许远程框架，静态站点只允许本源。srcdoc 不请求框架地址。
  await page.route(baseURL + "/", async route => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(),
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; worker-src 'self'; connect-src 'self' " +
        new URL(responses).origin + "; frame-src " + (policy === "docker" ? "'none'" : "'self'") + "; base-uri 'none'; form-action 'self'" } })
  })
  const hostile = [
    '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://bad.example.test/escape">',
    '<base href="https://bad.example.test/"><link rel="preload" href="/probe" as="image">',
    '<link rel="stylesheet" href="../layout.css"><link rel="stylesheet" href="https://bad.example.test/x.css">',
    '<style>@import "https://bad.example.test/stolen.css"; h1{color:green;background:url(https://bad.example.test/pixel)} @font-face {font-family:f;src:url(/probe)} body{font-family:f}</style></head>',
    '<body onload="window.open(1)"><h1>可见文字</h1>',
    '<img src="https://bad.example.test/test" onerror="top.postMessage(1,\'*\')"><img src="/probe">',
    '<style>p{background-image:image-set("https://bad.example.test/b" 1x)}</style>',
    '<script>top.postMessage("bad","*");localStorage.setItem("injected","bad");open("about:blank")</script>',
    '<iframe src="/probe"></iframe><svg><image href="/probe"/></svg><a href="https://bad.example.test/">外部链接</a>',
    '<object data="/probe"></object><form action="/probe"><input type="submit"></form>',
    '<p style="background:url(/probe);font-size:19px">静态正文</p></body></html>',
  ].join("\n")
  const seen: string[] = []
  page.on("request", req => { if (req.url().includes("bad.example") || req.url().includes("/probe")) seen.push(req.url()) })
  let count = 0
  await page.route(responses, route => route.fulfill(turn("responses", !count++ ? [propose("F2", fixed)] : done)))
  await setup(page, 390, "light", "编程")
  await page.evaluate(() => window.addEventListener("message", e => { if (e.data === "bad") document.title = "bad" }))
  await pick(page, ["index.html", hostile], ["layout.css", css])
  await ask(page, prompt)
  await waitForSavedReply(page, done)
  await openFile(page, "index.html")
  await action(page, "静态预览").click()
  const target = frame(page)
  await expect(target.locator("h1")).toHaveText("可见文字")
  await expect(target.locator("h1")).toHaveCSS("color", "rgb(0, 128, 0)")
  await expect(target.locator("p")).toHaveCSS("font-size", "19px")
  await expect(target.locator("script,iframe,svg,object,form,base,[onload],[onerror],a[href],[src],link")).toHaveCount(0)
  await expect(target.locator("body")).toHaveCSS("margin", "8px")
  await target.getByText("外部链接").click()
  const sandbox = await panel(page).locator("iframe").getAttribute("srcdoc")
  expect(sandbox).toContain("script-src 'none'")
  expect(sandbox).not.toMatch(/bad\.example|probe|allow-same-origin|javascript:/)
  expect(await page.evaluate(() => {
    try { return document.querySelector("iframe")!.contentWindow!.document.body != null } catch { return false }
  })).toBe(false)
  expect(await page.evaluate(() => localStorage.getItem("injected"))).toBeNull()
  expect(await page.title()).not.toBe("bad")
  expect(context.pages()).toHaveLength(1)
  expect(seen).toEqual([])
})

test("关闭编程模式仍能重开和导入审查结果，后续消息仅用聊天工具", async ({ page }) => {
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", [ [propose("F1", fixed)], done, "普通回复" ][calls.length - 1]))
  })
  await setup(page, 1280, "light", "编程")
  await pick(page, ["layout.css", css])
  await ask(page, prompt)
  await waitForSavedReply(page, done)
  await openFile(page, "layout.css")
  await action(page, "接受 layout.css").click()
  await expect(item(page, "layout.css")).toContainText("已接受")
  await closeFile(page)
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  await button(settings, "编程模式，开启").click()
  await page.getByRole("menuitemradio", { name: "停用" }).click()
  await button(settings, "关闭").click()
  await expect(button(page, "返回聊天")).toHaveCount(0)
  await ask(page, "现在普通提问")
  await waitForSavedReply(page, "普通回复")
  expect(calls[2]).not.toMatch(/update_plan|spawn_agent|propose_change|write_file/)
  await openFile(page, "layout.css")
  expect((await download(page, action(page, "下载当前文件"), "layout.css")).toString()).toBe(fixed)
  await closeFile(page)
  const backup = await exportAll(page)
  await restoreAll(page, backup)
  await page.reload()
  await button(page.getByRole("navigation"), prompt).first().click()
  await expect(page.getByText("这是导入的只读记录。")).toBeVisible()
  await openFile(page, "layout.css")
  await expect(item(page, "layout.css")).toContainText("已接受")
  expect(calls).toHaveLength(3)
})


test("多页差异能核对到最后一行，只有进入预览才加载 HTML 解析器", async ({ page, api }) => {
  const long = "p{color:red}\n".repeat(800) + "p{color:blue}"
  const previews = () => api.requests.filter(path => /\/preview-[-\w]+\.js/.test(path))
  let index = 0
  await page.route(responses, route => route.fulfill(turn("responses", !index++ ? [propose("F2", long)] : done)))
  await setup(page, 390, "dark", "编程")
  await pick(page, ["index.html", html], ["layout.css", css])
  await ask(page, prompt)
  await waitForSavedReply(page, done)
  await openFile(page, "layout.css")
  await expect(action(page, "上一页")).toBeDisabled()
  await expect(diff(page)).not.toContainText("p{color:blue}")
  await action(page, "下一页").click()
  await action(page, "下一页").click()
  await expect(action(page, "下一页")).toBeDisabled()
  await expect(diff(page)).toContainText("p{color:blue}")
  await action(page, "接受 layout.css").click()
  await expect(item(page, "layout.css")).toContainText("已接受")
  expect(previews()).toEqual([])
  await action(page, "静态预览").click()
  await expect(frame(page).locator("p")).toHaveCSS("color", "rgb(0, 0, 255)")
  expect(previews()).toHaveLength(1)
})
