import { text } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { testConfig } from "../../src/test/site"
import { action, button, closeFile, download, edit, exportAll, openFile, panel, pick, proposed, restoreAll, writeFile } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { mockOAuth, oauthBase, site, storage, test, useContainerPolicy, waitForSavedReply } from "./mock-api"
import { ask, calculate, call, completions, messagesOf, responses, selectMode, setup, shot, turn, useCompletions } from "./task-fixtures"

test.use({ features: { unified: false } })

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
      const input = messagesOf(body)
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
    await expect(menu.getByRole("menuitemcheckbox", { name: /深度研究/ })).toHaveCount(0)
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
    expect(policy).toContain("frame-src 'self'")
    expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval';")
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
  await expect(menu.getByRole("menuitemcheckbox", { name: /深度研究/ })).toHaveCount(0)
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

test.describe("关闭第三版站点开关", () => {
  test.use({ features: { pages: false, schedule: false, runCode: false, widgets: false, autoOpen: false, summary: false,
    statusAsk: false, memory: false, suggestions: false, notify: false, unified: false } })

  for (const protocol of ["responses", "chat"] as const) {
    test("手动普通对话、断流恢复、编程与备份往返 " + protocol, async ({ page, api }) => {
      const requests: string[] = []
      await page.route(protocol === "chat" ? completions : responses, route => {
        requests.push(route.request().postData()!)
        if (requests.length === 3) {
          const partial = protocol === "responses" ? { type: "response.output_text.delta", delta: "还有待核对" }
            : { choices: [{ delta: { content: "还有待核对" } }] }
          return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify(partial) + "\n\n" })
        }
        return route.fulfill(turn(protocol, [
          "普通问答正常", [calculate], "", "已恢复完成", [proposed("F1", "const n = 42")], "修改已准备",
        ][requests.length - 1]))
      })
      await setup(page, 1280, "light", "")
      if (protocol === "chat") await useCompletions(page)
      const menu = await openComposerMenu(page)
      await expect(menu.getByRole("menuitemradio")).toHaveText(["聊天", "工作", "编程"])
      await menu.getByRole("menuitem", { name: "对话设置" }).click()
      const general = await selectCategory(page, "通用")
      for (const label of ["通知", "页面", "定时检查", "在浏览器中运行代码", "图表和交互小工具", "自动打开成果",
        "对话摘要", "进度询问", "记忆", "追问建议", "聊天与工作合并"]) {
        await expect(general.getByRole("button", { name: new RegExp("^" + label + "，") })).toHaveCount(0)
      }
      await button(general, "关闭").click()
      await ask(page, "单次问答")
      await waitForSavedReply(page, "普通问答正常")
      expect(requests).toHaveLength(1)
      expect(requests[0]).not.toMatch(/update_plan|spawn_agent|run_code|propose_change/)
      if (protocol === "chat") expect(JSON.parse(requests[0]).stream_options).toEqual({ include_usage: true })
      await selectMode(page)
      await ask(page, "核对两项合计")
      await expect(button(page, "从已保存步骤继续")).toBeVisible()
      expect(requests).toHaveLength(3)
      expect(requests[1]).toContain("update_plan")
      expect(requests[1]).not.toContain("run_code")
      await button(page, "从已保存步骤继续").click()
      await button(page, "确认恢复").click()
      await waitForSavedReply(page, "已恢复完成")
      expect(requests).toHaveLength(4)
      await selectMode(page, "编程")
      await pick(page, ["count.js", "const n = 21"])
      await ask(page, "修改常量")
      await waitForSavedReply(page, "修改已准备")
      await expect(panel(page)).toHaveCount(0)
      await openFile(page, "count.js")
      await action(page, "接受 count.js").click()
      expect((await download(page, action(page, "下载当前文件"), "count.js")).toString()).toBe("const n = 42")
      await closeFile(page)
      const backup = await exportAll(page)
      expect(backup.conversations).toHaveLength(1)
      expect(backup.conversations[0].custom.mode).toBe("code")
      expect(Buffer.from(backup.originals[0].data, "base64").toString()).toBe("const n = 21")
      expect(JSON.stringify(backup)).not.toContain("sk-browser-test")
      const current = (await storage(page, "threads"))[0].remoteId
      await restoreAll(page, backup)
      const imported = (await storage(page, "threads")).find((t: { remoteId: string }) => t.remoteId !== current)
      expect(imported.custom.mode).toBe("code")
      const messages = (await storage(page, "messages:" + imported.remoteId)).messages
      const attachment = messages.flatMap((row: { message: { attachments?: unknown[] } }) => row.message.attachments ?? [])[0]
      expect(attachment.name).toBe("count.js")
      expect(attachment.fileId).toBeTruthy()
      const again = page.waitForEvent("download")
      await button(page, "导出全部对话").click()
      const roundTrip = JSON.parse(await text(await (await again).createReadStream()))
      expect(roundTrip.conversations).toHaveLength(2)
      for (const conversation of roundTrip.conversations) {
        expect(conversation.custom.mode).toBe("code")
        expect(conversation.artifacts).toMatchObject([{ name: "count.js", review: { decision: "kept", content: "const n = 42" } }])
      }
      const linked = roundTrip.originals.find((o: { id: string }) => o.id === attachment.fileId)
      expect(Buffer.from(linked.data, "base64").toString()).toBe("const n = 21")
      expect(requests).toHaveLength(6)
      expect(requests[4]).toContain("propose_change")
      expect(requests.join("")).not.toContain("run_code")
      expect(api.requests.some(path => path.startsWith("/pyodide/"))).toBe(false)
    })
  }
})

test("包含本机密钥的文本原件阻止原件备份，取消勾选可安全导出", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await pick(page, ["secret.txt", "字段 sk-browser-test"])
  await ask(page, "核验附件")
  await waitForSavedReply(page, "这是模拟回答。")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const dialog = await selectCategory(page, "数据")
  const include = dialog.getByRole("checkbox", { name: "包含原始文件" })
  await include.check()
  let count = 0
  page.on("download", () => count++)
  await button(dialog, "导出全部对话").click()
  await expect(dialog.getByRole("alert")).toContainText("原件包含当前密钥，已取消备份。")
  expect(count).toBe(0)
  await include.uncheck()
  const next = page.waitForEvent("download")
  await button(dialog, "导出全部对话").click()
  const data = await text(await (await next).createReadStream())
  expect(count).toBe(1)
  expect(data).toContain("字段 [已隐藏]")
  expect(data).not.toContain("sk-browser-test")
  expect(JSON.parse(data).originals).toBeUndefined()
})

test("敏感编辑稿仅下载脱敏副本，代码单文件和代码包均拒绝带出密钥", async ({ page }) => {
  const replies = [[writeFile("draft.md", "draft", "原文")], "文件已创建", [proposed("F1", "const n = 42")], "准备就绪"]
  await page.route(responses, route => route.fulfill(turn("responses", replies.shift()!)))
  await setup(page)
  await ask(page, "检查导出")
  await waitForSavedReply(page, "文件已创建")
  await action(page, "编辑").click()
  await edit(page).fill("本机备忘 sk-browser-test")
  const draft = await download(page, action(page, "下载编辑稿"), "draft.md")
  expect(draft.toString()).toBe("本机备忘 [已隐藏]")
  await expect(edit(page)).toHaveValue("本机备忘 sk-browser-test")
  await action(page, "保存修改").click()
  await expect(action(page, "保存修改")).toHaveCount(0)
  await closeFile(page)
  await selectMode(page, "编程")
  await pick(page, ["main.js", "const token = 'sk-browser-test'"])
  await ask(page, "调整常量")
  await waitForSavedReply(page, "准备就绪")
  let count = 0
  page.on("download", () => count++)
  for (const label of ["下载当前文件", "下载全部副本"]) {
    await action(page, label).click()
    await expect(panel(page).getByRole("alert")).toContainText("代码包含密钥，已取消下载。")
  }
  await action(page, "接受 main.js").click()
  expect((await download(page, action(page, "下载当前文件"), "main.js")).toString()).toBe("const n = 42")
  expect(count).toBe(1)
})

test("模型回传凭据不落入记忆、全文搜索、用量统计、备份或离线文件", async ({ page, context, baseURL }) => {
  const issues: string[] = []
  context.on("console", message => { if (message.text().includes("sk-browser-test")) issues.push("日志") })
  context.on("request", request => {
    const url = request.url()
    if (url.includes("sk-browser-test")) issues.push("请求地址")
    if (/favicon/i.test(url) && new URL(url).origin !== baseURL) issues.push("外部站点图标")
    if (request.headers().authorization && !url.startsWith(site.apiBase + "/")) issues.push("非 API 地址")
  })
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    const answer = route.request().postDataJSON().stream
      ? '公开结论 sk-browser-test {"access_token":"reply-sensitive"}' : '["偏好绿色 sk-browser-test","账号 password=\'preference-sensitive\'"]'
    return route.fulfill({ json: { ...turn("responses", answer).json, usage: { input_tokens: 7, output_tokens: 4 } } })
  })
  await page.addInitScript(base => localStorage.setItem("new-api-chat:" + base + ":apiKey", "sk-browser-test"), site.apiBase)
  await page.goto("/")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const preferences = await selectCategory(page, "个性化")
  await button(preferences, "记忆，停用").click()
  await page.getByRole("menuitemradio", { name: "开启" }).click()
  await button(preferences, "关闭").click()
  await ask(page, "公开资料")
  await expect(button(page, "已更新记忆")).toBeVisible()
  expect(await storage(page, "memories")).toMatchObject([{ text: "偏好绿色 [已隐藏]" }, { text: "账号 password='[已隐藏]'" }])
  const usage = await storage(page, "usage")
  expect(usage).toMatchObject([{ input: 14, output: 8, requests: 2 }])
  expect(JSON.stringify(usage)).not.toContain("sk-browser-test")
  await page.keyboard.press("Control+k")
  const search = page.getByRole("combobox", { name: "搜索对话内容" })
  await search.fill("公开结论")
  await expect(page.getByRole("option")).toContainText("[已隐藏]")
  await search.fill("reply-sensitive")
  await expect(page.getByText("没有找到相关对话")).toBeVisible()
  await search.fill("sk-browser-test")
  await expect(page.getByText("没有找到相关对话")).toBeVisible()
  await page.keyboard.press("Escape")
  const row = page.locator('[data-slot="aui_thread-list-item"]:visible').filter({ hasText: "公开资料" })
  await row.hover()
  await button(row, "更多操作").click()
  const html = await download(page, page.getByRole("menuitem", { name: "导出离线文件" }), "公开资料.html")
  expect(html.toString()).not.toMatch(/sk-browser-test|<script|https?:\/\//)
  expect(html.toString()).not.toContain("reply-sensitive")
  const exported = JSON.stringify(await exportAll(page))
  expect(exported).not.toContain("sk-browser-test")
  expect(exported).not.toMatch(/reply-sensitive|preference-sensitive/)
  expect(calls).toHaveLength(2)
  expect(calls[1]).not.toContain("sk-browser-test")
  expect(calls[1]).not.toContain("reply-sensitive")
  expect(issues).toEqual([])
})

test("资料库拒绝下载含旧凭据的文本原件，普通原件按原字节下载", async ({ page }) => {
  await setup(page, 1280, "light", "")
  await pick(page, ["旧档案.txt", "历史 Bearer synthetic-old"], ["记录.txt", "sk-SK"],
    ["旧记录.txt", "合法字符 \uFFFD 和 Bearer synthetic-old"], ["普通.txt", "合法字符 \uFFFD"])
  await ask(page, "查看文件")
  await waitForSavedReply(page, "这是模拟回答。")
  await button(page, "资料库").click()
  const library = page.getByRole("dialog", { name: "资料库" })
  let count = 0
  page.on("download", () => count++)
  await button(library, "下载原件 旧档案.txt").click()
  await expect(library.getByRole("alert")).toContainText("原件名称或内容含有凭据，已取消下载。")
  expect(count).toBe(0)
  expect((await download(page, button(library, "下载原件 记录.txt"), "记录.txt")).toString()).toBe("sk-SK")
  expect(count).toBe(1)
  await button(library, "下载原件 旧记录.txt").click()
  await expect(library.getByRole("alert")).toContainText("原件名称或内容含有凭据，已取消下载。")
  expect(count).toBe(1)
  expect((await download(page, button(library, "下载原件 普通.txt"), "普通.txt")).toString()).toBe("合法字符 \uFFFD")
  expect(count).toBe(2)
})

test("普通代码成果、卡片下载提示凭据，语言标识仍可下载", async ({ page }) => {
  const replies = [[writeFile("sk-SK.js", "draft", "export const code = 'sk-SK'")], "成果已创建"]
  await page.route(responses, route => route.fulfill(turn("responses", replies.shift()!)))
  await setup(page)
  await ask(page, "写代码")
  await waitForSavedReply(page, "成果已创建")
  expect((await download(page, action(page, "下载编辑稿"), "sk-SK.js")).toString()).toBe("export const code = 'sk-SK'")
  await action(page, "编辑").click()
  await edit(page).fill('const password = "test-private"')
  let downloads = 0
  page.on("download", () => downloads++)
  await action(page, "下载编辑稿").click()
  await expect(panel(page).getByRole("alert")).toContainText("代码包含密钥，已取消下载。")
  await action(page, "保存修改").click()
  await expect(action(page, "保存修改")).toHaveCount(0)
  await closeFile(page)
  await button(page, "下载 sk-SK.js").click()
  await expect(page.getByRole("alert")).toContainText("代码包含密钥，已取消下载。")
  await expect(button(page, "重试")).toHaveCount(0)
  expect(downloads).toBe(0)
})

test("普通问答与旧记录的来源、Markdown 网址和图片均排除凭据", async ({ page, context }) => {
  const issues: string[] = []
  context.on("request", r => {
    if (/sk-browser-test|sk-obsolete|link-secret|external-secret/.test(decodeURIComponent(r.url()))) issues.push("请求地址")
  })
  const safe = "https://example.test/public?q=2026"
  const links = [
    "https://example.test/path?info=sk-browser-test",
    "https://example.test/?access%5ftoken=link-secret",
    "https://example.test/path/%73%6b%2dobsolete",
  ]
  const answer = ["公开内容", "[安全链接](" + safe + ")", ...links.map((url, i) => "[不可发送" + i + "](" + url + ")"),
    "![内图](/test.png?key=sk-browser-test)", "![外图](https://images.example.test/test.png?token=external-secret)",
    "![普通外图](https://images.example.test/ok.png)"].join("\n\n")
  const annotations = [safe, ...links].map((url, i) => ({ type: "url_citation", url, title: "资料来源" + i }))
  await page.route(responses, r => r.fulfill({ json: { output: [
    { type: "message", content: [{ type: "output_text", text: answer, annotations }] },
  ] } }))
  await setup(page, 1280, "light", "")
  await ask(page, "查找资料")
  await waitForSavedReply(page, answer)
  for (const reload of [false, true]) {
    if (reload) {
      await page.reload()
      await page.getByText("查找资料", { exact: true }).first().click()
    }
    await expect(page.getByRole("link", { name: "安全链接" })).toHaveAttribute("href", safe)
    await expect(page.getByText("不可发送0", { exact: true })).toBeVisible()
    await expect(page.getByRole("link", { name: /不可发送/ })).toHaveCount(0)
    await expect(page.locator("img[src*='test.png']")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /普通外图/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /外图 ·/ }).filter({ hasNotText: "普通外图" })).toHaveCount(0)
    await button(page, "已搜索 · 1 个来源").click()
    await expect(page.getByRole("link", { name: /资料来源0/ })).toHaveAttribute("href", safe)
    await button(page, "右侧栏").click()
    const side = page.getByRole("region", { name: "右侧栏" })
    await expect(side.getByRole("link")).toHaveCount(1)
    await expect(side.getByRole("link")).toHaveAttribute("href", safe)
    await button(side, "关闭右侧栏").click()
  }
  expect(issues).toEqual([])
})
