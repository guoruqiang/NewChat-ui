import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { button, download, exportAll, openFile, panel, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { mockOAuth, oauthBase, site, test, waitForSavedReply } from "./mock-api"
import { ask, call, completions, responses, selectMode, setup, shot, turn, useCompletions } from "./task-fixtures"

test.use({ features: { unified: false } })

// 使用容器自己的启动脚本生成公开配置和响应头，所有目录及变量均为当前测试独有。
async function useContainerPolicy(page: Page, baseURL: string) {
  const root = resolve("test-results")
  mkdirSync(root, { recursive: true })
  const cwd = mkdtempSync(join(root, "release-site-"))
  try {
    mkdirSync(join(cwd, "dist"))
    mkdirSync(join(cwd, "web"))
    writeFileSync(join(cwd, "dist/config.json"), JSON.stringify({ ...testConfig, features: { unified: false } }))
    execFileSync(process.execPath, ["--experimental-strip-types", resolve("deploy/serve-config.mjs")], {
      cwd, stdio: "pipe", env: { SystemRoot: process.env.SystemRoot, TEMP: cwd, TMP: cwd, TMPDIR: cwd },
    })
    const config = JSON.parse(readFileSync(join(cwd, "web/config.json"), "utf8"))
    const serve = JSON.parse(readFileSync(join(cwd, "serve.json"), "utf8"))
    const headers: { key: string; value: string }[] = serve.headers[0].headers
    const policy = headers.find(h => h.key === "Content-Security-Policy")!.value
    expect(config).toMatchObject(testConfig)
    expect(policy).toContain("frame-src 'none'")
    expect(policy).toContain("connect-src 'self' " + new URL(site.apiBase).origin)
    await page.route(baseURL + "/config.json", route => route.fulfill({ json: config }))
    await page.route(baseURL + "/", async route => {
      const response = await route.fetch({ maxRedirects: 0 })
      await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } })
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

async function stored(page: Page) {
  return page.evaluate(async () => {
    const get = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const db = await get(indexedDB.open("keyval-store"))
    try {
      const table = db.transaction("keyval").objectStore("keyval")
      return JSON.stringify([await get(table.getAll()), await get(table.getAllKeys())])
    } finally { db.close() }
  })
}

for (const protocol of ["responses", "chat"] as const) {
  const endpoint = protocol === "responses" ? responses : completions
  test("OAuth、聊天密钥、引用与本机任务记录保持隔离 " + protocol, async ({ page, context, baseURL }) => {
    const issues: string[] = []
    const usage = new Map<string, number>()
    const sensitive = /mock-access|sk-from-oauth|sk-in-citation|mock-private/i
    context.on("console", msg => { if (sensitive.test(msg.text())) issues.push("控制台") })
    context.on("weberror", error => { if (sensitive.test(error.error().message)) issues.push("未处理异常") })
    context.on("request", req => {
      const address = new URL(req.url())
      const header = req.headers().authorization
      if (sensitive.test(address.href) || sensitive.test(req.postData() ?? "")) issues.push("地址或正文")
      if (!header) return
      if (header === "Bearer mock-access") {
        if (!req.url().startsWith(oauthBase + "/")) issues.push("授权服务以外的访问令牌")
      } else if (header === "Bearer sk-from-oauth") {
        if (!req.url().startsWith(site.apiBase + "/")) issues.push("会话接口之外的聊天密钥")
      } else issues.push("意外身份标识")
      usage.set(req.url(), 1 + (usage.get(req.url()) ?? 0))
    })
    await mockOAuth(page, baseURL!, undefined, { unified: false })
    await page.route(oauthBase + "/oauth2/userinfo", route => route.fulfill({ json: { sub: "matrix-user", preferred_username: "小夏" } }))
    await page.route(oauthBase + "/api/v1/oauth/balance", route => route.fulfill({ json: { data: { quota: 5000000 } } }))
    await page.route(site.apiBase + "/api/usage/token/", route => route.fulfill({ json: { data: { total_available: 2500000 } } }))
    let count = 0
    const replies = [[call("spawn_agent", "investigate", { task: "复核", source_ids: [], web: true }),
      call("wait_agent", "wait", { agent_ids: ["A1"] })], [writeFile("简报.md", "write", "观测摘要")], "已保存简报。"]
    await page.route(endpoint, async route => {
      const body = route.request().postDataJSON()
      const input = body.input ?? body.messages
      if (input[0].content.includes("只读子智能体")) {
        const child = "已核实 sk-from-oauth · https://reports.example.test/path?access_token=mock-private"
        if (protocol === "chat") return route.fulfill(turn(protocol, child))
        return route.fulfill({ json: { output: [{ type: "message", content: [{ type: "output_text", text: child,
          annotations: [
            { type: "url_citation", url: "https://reports.example.test/path?year=2026", title: "公开来源 sk-in-citation" },
            { type: "url_citation", url: "https://reports.example.test/secret?key=sk-from-oauth", title: "隐藏来源" },
          ],
        }] }] } })
      }
      return route.fulfill(turn(protocol, replies[count++]))
    })
    await page.goto("/auto_login")
    await expect(page.getByRole("combobox")).toBeVisible()
    if (protocol === "chat") await useCompletions(page)
    await selectMode(page)
    await ask(page, "生成核对简报")
    await waitForSavedReply(page, "已保存简报。")
    expect(count).toBe(3)
    const content = await stored(page)
    expect(content).toContain("已核实 [已隐藏]")
    if (protocol === "responses") {
      expect(content).toContain("公开来源 [已隐藏]")
      expect(content).not.toContain("隐藏来源")
    }
    expect(sensitive.test(content)).toBe(false)
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("mock-access"))).toBe(false)
    const backup = JSON.stringify(await exportAll(page))
    expect(sensitive.test(backup)).toBe(false)
    expect(backup).not.toMatch(/Authorization|apiKey|keyId|access_token=mock-private|signature/)
    expect(backup).toContain("观测摘要")
    expect(usage.get(oauthBase + "/api/v1/oauth/tokens")).toBe(1)
    expect(usage.get(oauthBase + "/oauth2/userinfo")).toBe(1)
    expect(usage.get(oauthBase + "/api/v1/oauth/balance")).toBe(1)
    expect(usage.get(site.apiBase + "/api/usage/token/")).toBe(1)
    expect(usage.get(endpoint)).toBe(4)
    expect(usage.has(protocol === "responses" ? completions : responses)).toBe(false)
    expect(issues).toEqual([])
  })

  test("四项开关停用后旧成果可读，普通问答只调用原接口一次 " + protocol, async ({ page, api }) => {
    const name = "核验记录.md"
    const title = "保存核验记录"
    const original = "# 核验\n\n结果已确认。"
    const intro = "记录已创建。"
    const requests: string[] = []
    await page.route(endpoint, route => {
      requests.push(route.request().postData()!)
      return route.fulfill(turn(protocol, [[writeFile(name, "save", original)], intro, "普通对话正常。"][requests.length - 1]))
    })
    await setup(page)
    if (protocol === "chat") await useCompletions(page)
    await ask(page, title)
    await waitForSavedReply(page, intro)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const settings = await selectCategory(page, "通用")
    for (const flag of ["子智能体", "办公文件导出", "编程模式", "工作模式"]) {
      await button(settings, flag + "，开启").click()
      const choices = page.getByRole("menu", { name: flag + "，开启", exact: true })
      await expect(choices.getByRole("menuitemradio", { name: "开启", exact: true })).toBeChecked()
      await choices.getByRole("menuitemradio", { name: "停用", exact: true }).click()
      await expect(button(settings, flag + "，停用")).toBeVisible()
    }
    await button(settings, "关闭").click()
    await page.reload()
    await button(page.getByRole("navigation"), title).click()
    await expect(button(page, "返回聊天")).toHaveCount(0)
    await openFile(page, name)
    await expect(panel(page).getByRole("textbox", { name: "编辑稿" })).toHaveValue(original)
    await expect(button(panel(page), "导出为…")).toHaveCount(0)
    expect((await download(page, button(panel(page), "下载编辑稿"), name)).toString()).toBe(original)
    await button(panel(page), "关闭工作区").click()
    const menu = await openComposerMenu(page)
    for (const mode of ["工作", "编程"]) await expect(menu.getByRole("menuitemradio", { name: mode, exact: true })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await ask(page, "按原设置回答")
    await waitForSavedReply(page, "普通对话正常。")
    expect(requests).toHaveLength(3)
    expect(requests[2]).not.toMatch(/update_plan|spawn_agent|wait_agent|request_user_input|write_file|propose_change|核验记录\.md/)
    expect(requests[2]).toContain("calculate")
    expect(JSON.parse(requests[2]).store).toBe(false)
    expect(api.chats).toEqual([])
  })
}

for (const width of [1280, 390]) for (const scheme of ["light", "dark"] as const) {
  test("英文编程核对、接受、预览和下载 " + width + scheme, async ({ page, baseURL }) => {
    if (scheme === "dark") await useContainerPolicy(page, baseURL!)
    const protocol = scheme === "dark" ? "chat" : "responses"
    const html = '<link rel="stylesheet" href="layout.css"><main>Campus trial</main>'
    const css = "main { width: 880px; }"
    const fixed = "main { width: 100%; max-width: 880px; }"
    const reply = "Review the proposed CSS change. The HTML stays as supplied."
    const requests: string[] = []
    await page.route(protocol === "responses" ? responses : completions, route => {
      requests.push(route.request().postData()!)
      return route.fulfill(turn(protocol, requests.length === 1 ? [
        call("propose_change", "change", { file_id: "F2", base_version: 1, content: fixed }),
      ] : reply))
    })
    const response = page.waitForResponse(r => r.url() === baseURL + "/" && r.request().resourceType() === "document")
    await setup(page, width, scheme, "")
    const policy = (await response).headers()["content-security-policy"]
    expect(policy).toContain(scheme === "dark" ? "frame-src 'none'" : "frame-src 'self'")
    if (protocol === "chat") await useCompletions(page)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    await selectCategory(page, "通用")
    await button(page, "语言，简体中文").click()
    await page.getByRole("menuitemradio", { name: "English" }).click()
    await button(page, "Close").click()
    const open = button(page, "Add files or change chat settings")
    await open.click()
    await page.getByRole("menuitemradio", { name: "Code", exact: true }).click()
    const choose = page.waitForEvent("filechooser")
    await open.click()
    await page.getByRole("menuitem", { name: "Upload images and files" }).click()
    await (await choose).setFiles([
      { name: "index.html", mimeType: "text/plain", buffer: Buffer.from(html) },
      { name: "layout.css", mimeType: "text/plain", buffer: Buffer.from(css) },
    ])
    await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
    await ask(page, "Fix horizontal scrolling on mobile.")
    await waitForSavedReply(page, reply)
    await button(page, "Open layout.css").click()
    const region = page.getByRole("region", { name: "File workspace" })
    await expect(region).toContainText("Code and tests have not been run.")
    await expect(region).toContainText("1 file to review")
    await expect(region).toContainText("Unchanged")
    const suffix = "-" + width + "-" + scheme
    await shot(page, "AV/code/diff" + suffix)
    await button(region, "Accept layout.css").click()
    await expect(region).toContainText("Accepted 1/1")
    await button(region, "Static preview").click()
    const frame = page.frameLocator("iframe[title='Static preview']")
    await expect(frame.locator("main")).toHaveText("Campus trial")
    await expect(frame.locator("html").evaluate(e => e.scrollWidth === e.clientWidth)).resolves.toBe(true)
    await shot(page, "AV/code/result" + suffix)
    expect((await download(page, button(region, "Download current file"), "layout.css")).toString()).toBe(fixed)
    expect(requests[0]).toContain("对本轮所选代码文件提交一个待审查的完整新版本")
    expect(requests).toHaveLength(2)
  })
}

test("普通对话的 Markdown 与备份均遮盖历史标题、凭据和认证链接", async ({ page }) => {
  const reply = "保留 task-title mask-image。Bearer mock.secret+token 和 https://papers.example.test/read?access_token=mock-secure&year=2026"
  await page.route(responses, route => route.fulfill(turn("responses", reply)))
  await setup(page, 1280, "light", "")
  await ask(page, "sk-old_value 不应进入文件。")
  await waitForSavedReply(page, reply)
  await button(page, "账户菜单").click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const settings = await selectCategory(page, "数据")
  for (const name of ["导出当前对话为 Markdown", "导出全部对话"]) {
    const next = page.waitForEvent("download")
    await button(settings, name).click()
    const content = await text(await (await next).createReadStream())
    expect(content).toContain("task-title mask-image")
    expect(content).toContain("access_token=[已隐藏]&year=2026")
    expect(content).not.toMatch(/sk-old|mock\.secret|mock-secure|sk-browser-test/)
  }
})

test("站点关闭工作和编程后，加号菜单和通用设置都不再提供入口，普通问答不受影响", async ({ page, api }) => {
  await page.route("**/config.json", route => route.fulfill({ json: {
    ...testConfig, features: { work: false, code: false, agents: false, office: false },
  } }))
  await setup(page, 1280, "light", "")
  const menu = await openComposerMenu(page)
  for (const mode of ["工作", "编程"]) await expect(menu.getByRole("menuitemradio", { name: mode, exact: true })).toHaveCount(0)
  await menu.getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "通用")
  for (const flag of ["工作模式", "编程模式", "子智能体", "办公文件导出"]) await expect(settings.getByRole("button", { name: new RegExp("^" + flag + "，") })).toHaveCount(0)
  await button(settings, "关闭").click()
  await ask(page, "普通问题")
  await waitForSavedReply(page, "这是模拟回答。")
  expect(api.chats).toHaveLength(1)
  expect(api.chats[0]).not.toMatch(/update_plan|spawn_agent|request_user_input/)
})

test("模型按 ID 分为 OpenAI、Gemini、DeepSeek 三组，不按渠道名，其他系列不显示", async ({ page }) => {
  await page.route(site.apiBase + "/v1/models", route => route.fulfill({ json: { data: [
    site.defaultModel, "gemini-4-hydrogen", "gemini-4-neon", "deepseek-v4-flash", "deepseek-chat",
    "claude-sonnet-5", "qwen-max", "glm-5",
  ].map(id => ({ id, owned_by: id.startsWith("gemini") ? "sub2api" : "newapi" })) } }))
  await setup(page, 1280, "light", "")
  await page.getByRole("combobox").click()
  await expect(page.getByRole("listbox").getByRole("group")).toHaveCount(3)
  await expect(page.getByRole("group", { name: "OpenAI", exact: true }).getByRole("option")).toHaveText(["GPT-6.3 Astra"])
  await expect(page.getByRole("group", { name: "Gemini", exact: true }).getByRole("option")).toHaveText(["gemini-4-hydrogen", "gemini-4-neon"])
  await expect(page.getByRole("group", { name: "DeepSeek", exact: true }).getByRole("option")).toHaveText(["deepseek-v4-flash", "DeepSeek Chat"])
  for (const hidden of ["claude-sonnet-5", "qwen-max", "glm-5", "newapi", "sub2api"]) await expect(page.getByText(hidden)).toHaveCount(0)
  await shot(page, "review/model-groups-1280-light")
})
