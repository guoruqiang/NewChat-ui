import { expect, type Page } from "@playwright/test"
import { action, button, exportAll, openFile, panel, pick, restoreAll } from "./artifact-fixtures"
import { site, test, useContainerPolicy, waitForSavedReply } from "./mock-api"
import { ask, call, completions, responses, setLimit, setup, shot, turn, useCompletions } from "./task-fixtures"
import { openComposerMenu, selectCategory } from "./controls"

const block = (language: string, code: string) => "```" + language + "\n" + code + "\n```"
const runners = (page: Page) => page.locator("[data-slot=code-runner]")
const terminal = (page: Page) => page.locator("[data-slot=terminal-block]")

for (const [deployment, width, color, en] of [
  ["nginx", 1280, "light", false], ["nginx", 390, "dark", false],
  ["docker", 1280, "dark", true], ["docker", 390, "light", true],
] as const) {
  test(deployment + " " + width + " 按需运行 Python 和 JS，继续提问不改草稿", async ({ page, api, baseURL }) => {
    if (deployment === "docker") await useContainerPolicy(page, baseURL!)
    if (en) await page.addInitScript(() => { if (window === top) localStorage.setItem("new-api-chat:language", "en") })
    await setup(page, width, color, "")
    const requests = api.requests
    expect(requests.filter(x => /pyodide|runner[.-]|worker-/.test(x))).toEqual([])
    api.reply = [block("python", 'import sys\nprint("小麦", 6*7)\nprint("warning", file=sys.stderr)'),
      block("js", 'console.log("coffee", 21 * 2)')].join("\n")
    await ask(page, "展示两个例子")
    await expect(runners(page)).toHaveCount(2)
    expect(api.chats).toHaveLength(1)
    expect(api.chats[0]).not.toContain("run_code")
    expect(requests.filter(x => x.includes("pyodide"))).toEqual([])
    const run = en ? "Run" : "运行"
    await expect(runners(page).first()).toContainText(en ? "Not run" : "未运行")
    await button(runners(page).last(), run).click()
    await expect(terminal(page)).toContainText("coffee 42")
    expect(requests.filter(x => x.includes("pyodide"))).toEqual([])
    const relay = page.waitForResponse(baseURL + "/runner.html")
    await button(runners(page).first(), run).click()
    const policy = (await relay).headers()["content-security-policy"]
    expect(policy).toContain("worker-src data:")
    // Safari 拒绝在不透明来源的 Worker 中导入 blob: 模块。
    expect(policy).toContain("script-src 'unsafe-inline' data: 'wasm-unsafe-eval'")
    expect(policy).toContain("connect-src 'none'")
    expect(policy).toContain("sandbox allow-scripts")
    expect(policy).not.toMatch(/allow-same-origin|'unsafe-eval'/)
    const result = runners(page).first().locator("[data-slot=terminal-block]")
    await expect(result).toContainText("小麦 42", { timeout: 10000 })
    await expect(result.locator("[data-stream=stderr]")).toHaveText("warning")
    await expect(result.getByRole("group", { name: en ? "Standard output" : "标准输出" })).toContainText("小麦 42")
    await expect(result.getByRole("group", { name: en ? "Standard error" : "标准错误" })).toHaveText("warning")
    await expect(result).toContainText(en ? "Exit 0" : "退出码 0")
    expect(requests.filter(x => x.startsWith("/pyodide/"))).toHaveLength(5)
    await expect(page.locator("iframe[src='/runner.html']")).toHaveCount(0)
    await expect(page.locator(".aui-code-header-root")).toHaveCount(2)
    await shot(page, "BE/" + deployment + "-" + width)
    expect(api.chats).toHaveLength(1)
    await page.locator("[data-chat-input]").fill("已有草稿")
    api.reply = "已按结果核对"
    await button(runners(page).first(), en ? "Send output to model" : "交给模型继续").click()
    await expect(page.getByText(api.reply)).toBeVisible()
    await expect(page.locator("[data-chat-input]")).toHaveValue("已有草稿")
    expect(api.chats).toHaveLength(2)
    expect(api.chats[1]).toContain("小麦 42")
    expect(api.chats[1]).not.toContain("已有草稿")
  })
}

test("JS 错误堆栈用短文件名代替整段代码的地址，字符与顶层 await 原样执行", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  api.reply = block("js", 'const text = await Promise.resolve("100% #小麦 🌾")\nconsole.log(text)\nconsole.error(new Error("失败").stack)')
  await ask(page, "核对堆栈")
  await button(runners(page), "运行").click()
  await expect(terminal(page).getByRole("group", { name: "标准输出" })).toHaveText("100% #小麦 🌾")
  const stderr = terminal(page).getByRole("group", { name: "标准错误" })
  await expect(stderr).toContainText("main.js:3")
  await expect(stderr).not.toContainText("data:text")
})

test("Python 死循环 30 秒后强制终止并可运行下一段", async ({ page, api }) => {
  test.setTimeout(55_000)
  await setup(page, 1280, "light", "")
  api.reply = [block("python", "while True: pass"), block("python", "print(3**4)")].join("\n")
  await ask(page, "验证超时")
  const started = Date.now()
  const created = page.waitForEvent("worker")
  await button(runners(page).first(), "运行").click()
  const worker = await created
  const closed = worker.waitForEvent("close", { timeout: 40_000 })
  const frame = page.locator("iframe[src='/runner.html']")
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts")
  await page.locator("[data-chat-input]").fill("主页面仍可输入")
  await expect(terminal(page)).toContainText("运行超时", { timeout: 40_000 })
  await closed
  expect(Date.now() - started).toBeGreaterThanOrEqual(30_000)
  await expect(terminal(page)).not.toContainText("退出码 0")
  await expect(frame).toHaveCount(0)
  await button(runners(page).last(), "运行").click()
  await expect(terminal(page).last()).toContainText("81", { timeout: 10_000 })
  await expect(page.locator("[data-chat-input]")).toHaveValue("主页面仍可输入")
  expect(api.chats).toHaveLength(1)
})

test.describe("任务代码工具", () => {
  test.use({ features: { unified: false, autoOpen: false } })

  for (const protocol of ["chat", "responses"] as const) for (const sameBatch of [false, true]) {
    test(protocol + " 只采用附件后保留" + (sameBatch ? "同批" : "下一轮") + "运行的新结果", async ({ page }) => {
      const bodies: string[] = []
      const question = call("request_user_input", "scope", { scope: "question", question: "核对范围？" })
      const run = call("run_code", "fresh", { language: "js", code: 'console.log("本轮", 11 * 13) // 新参数' })
      const older = call("run_code", "old", { language: "js", code: 'console.log("旧输出") // 旧参数' })
      const replies = sameBatch ? [[older, question, run], "按新范围回答"] : [[question], [run], "按新范围回答"]
      await page.route(protocol === "chat" ? completions : responses, route => {
        bodies.push(route.request().postData()!)
        return route.fulfill(turn(protocol, replies.shift()!))
      })
      await setup(page)
      if (protocol === "chat") await useCompletions(page)
      await ask(page, "运行并答复")
      await page.getByLabel("你的答复").fill("只采用附件")
      await button(page, "提交答复").click()
      await waitForSavedReply(page, "按新范围回答")
      expect(bodies).toHaveLength(sameBatch ? 2 : 3)
      const last = bodies.at(-1)!
      expect(last).toContain("只采用附件")
      expect(last).toContain("本轮 143")
      if (sameBatch) expect(last).not.toMatch(/旧输出|旧参数|新参数|核对范围/)
    })
  }

  for (const protocol of ["chat", "responses"] as const) for (const mode of ["工作", "编程"]) {
    test(protocol + mode + " 回传真正的两路输出，展开工具查看终端", async ({ page }) => {
      const bodies: string[] = []
      const python = mode === "工作"
      const language = python ? "python" : "javascript"
      const code = python ? 'import sys\nprint(17 * 19)\nprint("日志甲",file=sys.stderr)' : 'console.log(17 * 19);console.error("日志甲")'
      await page.route(protocol === "chat" ? completions : responses, route => {
        bodies.push(route.request().postData()!)
        return route.fulfill(turn(protocol, bodies.length === 1 ? [call("run_code", "run", { language, code })] : "已完成核对"))
      })
      const mobile = protocol === "chat" && !python
      await setup(page, mobile ? 390 : 1280, "light", mode)
      if (protocol === "chat") await useCompletions(page)
      if (!python) await pick(page, ["calc.js", code])
      await ask(page, "核验乘法")
      await waitForSavedReply(page, "已完成核对")
      expect(bodies).toHaveLength(2)
      const initial = JSON.parse(bodies[0])
      expect(initial.store).toBe(false)
      expect(initial.tools.map((item: { name: string; function?: { name: string } }) => item.function?.name ?? item.name)).toContain("run_code")
      const next = JSON.parse(bodies[1])
      const items = next.input ?? next.messages
      const raw = items.find((item: { role?: string; type?: string }) => item.role === "tool" || item.type === "function_call_output")
      const envelope = JSON.parse(raw.output ?? raw.content)
      expect(envelope).toMatchObject({ call_id: "run", ok: true })
      expect(JSON.parse(envelope.output)).toMatchObject({ language, stdout: "323\n", stderr: "日志甲\n", exitCode: 0, truncated: false, ms: expect.any(Number) })
      const activity = page.locator("[data-slot=run-activity]")
      await expect(activity).not.toContainText("代码和测试均未运行。")
      await activity.getByRole("button").first().click()
      await expect(terminal(page)).toContainText("退出码 0")
      await expect(terminal(page)).toContainText("日志甲")
      if (!python) await expect(activity).toContainText("已运行代码片段")
      if (protocol === "responses" && !python) await shot(page, "BE/tool")
      if (mobile) await shot(page, "BE/fix1-tool-390")
    })
  }

  test("编程只执行选中的单文件，切换与接受修改均清除旧结果", async ({ page }) => {
    const replies = [[call("propose_change", "change", { file_id: "F1", base_version: 1, content: "print(202)" })], "请审查修改"]
    await page.route(responses, route => route.fulfill(turn("responses", replies.shift()!)))
    await setup(page, 1280, "dark", "编程")
    await pick(page, ["first.py", "print(101)"], ["other.js", "console.log(303)"])
    await ask(page, "检查文件")
    await waitForSavedReply(page, "请审查修改")
    await openFile(page, "first.py")
    await action(page, "运行").click()
    await expect(terminal(page)).toContainText("101", { timeout: 10000 })
    await action(page, "接受 first.py").click()
    await expect(terminal(page)).toHaveCount(0)
    await action(page, "运行").click()
    await expect(terminal(page)).toContainText("202", { timeout: 10000 })
    await panel(page).getByRole("group", { name: "文件树" }).getByRole("button").filter({ hasText: "other.js" }).click()
    await expect(terminal(page)).toHaveCount(0)
    await action(page, "运行").click()
    await expect(terminal(page)).toContainText("303")
    await shot(page, "BE/review")
    await page.locator("[data-chat-input]").fill("工作区外草稿")
    await page.unroute(responses)
    await action(page, "交给模型继续").click()
    await expect(page.getByText("这是模拟回答。")).toBeVisible()
    await expect(page.locator("[data-chat-input]")).toHaveValue("工作区外草稿")
  })

  test("用户停用后不声明运行工具，保留代码和复制", async ({ page, api }) => {
    await setup(page)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const dialog = await selectCategory(page, "通用")
    await dialog.getByRole("button", { name: "在浏览器中运行代码，开启" }).click()
    await page.getByRole("menuitemradio", { name: "停用" }).click()
    await button(dialog, "关闭").click()
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.endsWith(":feature:runCode"))
      .map(k => localStorage.getItem(k)))).toEqual(["off"])
    api.reply = block("python", "print(21)")
    await ask(page, "显示代码")
    await expect(page.locator(".aui-code-header-root")).toHaveCount(1)
    await expect(runners(page)).toHaveCount(0)
    expect(api.chats).toHaveLength(1)
    expect(api.chats[0]).not.toContain("run_code")
    expect(api.requests.filter(x => /pyodide|runner[.-]|worker-/.test(x))).toEqual([])
  })

  test("导入的代码工具记录只读，损坏的输出不展示、不执行、不重放", async ({ page, api }) => {
    const code = 'console.log(21 * 2)'
    const calls = [call("run_code", "a", { language: "js", code }), call("run_code", "b", { language: "js", code })]
    const replies = [calls, "计算完毕"]
    await page.route(responses, route => route.fulfill(turn("responses", replies.shift()!)))
    await setup(page)
    await ask(page, "核对运行记录")
    await waitForSavedReply(page, "计算完毕")
    const backup = await exportAll(page)
    expect(JSON.stringify(backup)).not.toContain(code)
    const parts = backup.conversations[0].messages.at(-1).message.content
    const task = parts.find((part: { name?: string }) => part.name === "task").data
    expect(JSON.parse(task.calls[0].output)).toMatchObject({ stdout: "42\n" })
    task.calls[1].output = '{"stderr":{"code":"恶意记录"}}'
    const before = api.requests.filter(x => x === "/runner.html")
    expect(before).toHaveLength(2)
    await restoreAll(page, backup)
    await page.reload()
    await button(page.getByRole("navigation"), "核对运行记录").first().click()
    const activity = page.locator("[data-slot=run-activity]")
    await expect(activity).toContainText("导入的运行记录，未在本机执行。")
    await activity.getByRole("button").first().click()
    await expect(terminal(page)).toHaveCount(1)
    await expect(terminal(page)).toContainText("42")
    await expect(activity).toContainText("运行记录无效，无法显示。")
    await expect(activity).not.toContainText("恶意记录")
    await expect(runners(page)).toHaveCount(0)
    expect(api.requests.filter(x => x === "/runner.html")).toEqual(before)
  })
})

test("仅完整正文支持的代码围栏提供按钮，提问和思考过程均无入口", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  const text = [block("ts", "type Hint = number"), block("js", "console.log(23)")].join("\n")
  await page.route(responses, route => route.fulfill({ json: { output: [
    { type: "reasoning", summary: [{ type: "summary_text", text: block("python", "print(39)") }] },
    { type: "message", content: [{ type: "output_text", text }] },
  ] } }))
  await ask(page, block("js", "console.log(11)"))
  await button(page, "思考过程").click()
  await expect(runners(page)).toHaveCount(1)
  expect(api.requests.filter(x => /pyodide|runner\.html|worker-/.test(x))).toEqual([])
  await button(runners(page), "运行").click()
  await expect(terminal(page).locator("[data-stream=stdout]")).toHaveText("23")
})

test("Python 和 JS 的独立 Worker 均不能获取页面存储、联网或伪造结果", async ({ page, api, baseURL }) => {
  await page.addInitScript(() => {
    if (window === top) {
      window.addEventListener("message", ({ data }) => {
        if (data?.checkWorker) document.documentElement.dataset.workers = (document.documentElement.dataset.workers ?? "") + data.checkWorker
      })
    } else if (location.pathname === "/runner.html") {
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(target, worker, args) {
          const payload = JSON.stringify(args[0])
          parent.postMessage({ checkWorker: /sk-browser-|authorization|apiKey/i.test(payload) ? "X" : "O" }, "*")
          return Reflect.apply(target, worker, args)
        },
      })
    }
  })
  await setup(page, 1280, "light", "")
  const remote = "https://runner-probe.example.test/remote"
  const local = baseURL + "/runner-probe"
  const script = `
postMessage({stdout: "fake-success", exitCode: 0})
for (const access of [
  () => localStorage.getItem("test"),
  () => document.cookie,
  () => parent.location,
  () => indexedDB.open("keyval-store"),
  () => fetch("${remote}"),
  () => new XMLHttpRequest(),
  () => new WebSocket("wss://runner-probe.example.test/socket"),
  () => importScripts("${local}"),
  () => WorkerGlobalScope.prototype.fetch.call(self, "${local}"),
  () => WorkerGlobalScope.prototype.fetch.call(self, "${remote}"),
  () => import("${remote}"),
]) {
  try { await access(); console.error("allowed") }
  catch (error) { console.log(error.name) }
}
console.log("runner-only-marker")
`
  const python = `
import js, pyodide.http
js.postMessage("fake-success")
try: await pyodide.http.pyfetch("${remote}")
except OSError: print("http disabled")
try: js.fetch("${local}")
except Exception: print("fetch disabled")
try: js.indexedDB.open("keyval-store")
except Exception: print("storage disabled")
print(hasattr(js, "localStorage"), hasattr(js, "document"), hasattr(js, "parent"))
raise SystemExit(7)
`
  const workers: string[] = [], leaked: string[] = []
  page.on("worker", worker => workers.push(worker.url()))
  page.on("request", request => {
    if (/pyodide|runner|worker-/.test(request.url()) && (request.headers().authorization || request.url().includes("sk-browser-test"))) {
      leaked.push(request.resourceType())
    }
  })
  api.reply = [block("javascript", script), block("python", python)].join("\n")
  await ask(page, "验证隔离")
  await button(runners(page).first(), "运行").click()
  const js = terminal(page).first()
  await expect(js).toContainText("runner-only-marker")
  const stdout = await js.locator("[data-stream=stdout]").innerText()
  expect(stdout.trim().split("\n")).toHaveLength(12)
  expect(stdout).toContain("SecurityError")
  await expect(js.locator("[data-stream=stderr]")).toHaveCount(0)
  await button(runners(page).last(), "运行").click()
  const py = terminal(page).last()
  await expect(py).toContainText("退出码 7", { timeout: 10000 })
  await expect(py.locator("[data-stream=stdout]")).toHaveText("http disabled\nfetch disabled\nstorage disabled\nFalse False False")
  expect(workers).toHaveLength(2)
  await expect(page.locator("html")).toHaveAttribute("data-workers", "OO")
  for (const url of workers) {
    expect(url).toMatch(/^data:text\/javascript,/)
    expect(decodeURIComponent(url)).not.toMatch(/sk-browser-test|runner-only-marker|fake-success|keyval-store|http disabled/)
  }
  expect(leaked).toEqual([])
  expect(api.requests).not.toContain("/runner-probe")
  expect(api.chats).toHaveLength(1)
})

test("两路各保留 UTF-8 完整字符，复制与交给模型不传超限尾部", async ({ page, api }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (value: string) => { document.body.dataset.copied = value } },
  }))
  await setup(page, 1280, "light", "")
  await setLimit(page, 120000)
  api.reply = block("js", 'console.log("a".repeat(65535) + "汉"); console.error("b".repeat(65532) + "🍐🍐")')
  await ask(page, "截断")
  await button(runners(page), "运行").click()
  const result = terminal(page)
  await expect(result).toContainText("输出已截断")
  const stdout = "a".repeat(65535), stderr = "b".repeat(65532) + "🍐"
  expect(await result.locator("[data-stream=stdout]").textContent()).toBe(stdout)
  expect(await result.locator("[data-stream=stderr]").textContent()).toBe(stderr)
  await button(result, "复制输出").click()
  await expect(button(result, "已复制")).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.body.dataset.copied)).toBe(stdout + "\n" + stderr)
  expect(api.chats).toHaveLength(1)
  await button(runners(page), "交给模型继续").click()
  const warning = page.getByRole("alertdialog", { name: "上下文过长" })
  await expect(warning).toContainText("120000")
  expect(api.chats).toHaveLength(1)
  await button(warning, "仍然发送").click()
  await expect.poll(() => api.chats.length).toBe(2)
  const prompt = JSON.parse(api.chats[1]).input.at(-1).content
  expect(JSON.parse(prompt.slice(prompt.indexOf("{")))).toMatchObject({ stdout, stderr, truncated: true })
})

test("拒绝敏感代码，不加载执行器；生成的敏感值在发送或显示前清除", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  api.reply = [block("python", 'token = "private-fixture"'),
    block("javascript", 'console.log("sk" + "-from-output"); throw new Error("invalid input")')].join("\n")
  await ask(page, "检查凭据")
  await button(runners(page).first(), "运行").click()
  await expect(runners(page).first().getByRole("alert")).toHaveText("代码包含凭据，未运行。")
  expect(api.requests.filter(path => /pyodide|runner\.html|worker-/.test(path))).toEqual([])
  await button(runners(page).last(), "运行").click()
  await expect(terminal(page)).toContainText("退出码 1")
  await expect(terminal(page)).toContainText("invalid input")
  await expect(terminal(page)).toContainText("[已隐藏]")
  await expect(terminal(page)).not.toContainText("sk-from-output")
  api.reply = "请检查输入"
  await button(runners(page).last(), "交给模型继续").click()
  await expect(page.getByText(api.reply)).toBeVisible()
  expect(api.chats[1]).not.toContain("sk-from-output")
})

test("加载失败保留 HTTP 和脱敏说明，手动停止 JS 后再运行 Python", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  api.reply = [block("python", 'print("ok",end="")\nraise ValueError("wrong value")'), block("js", "while(true){}")].join("\n")
  await ask(page, "检查错误")
  await page.route("**/pyodide/pyodide.mjs", route => route.fulfill({ status: 503, json: { error: { message: "temporarily offline sk-runtime" } } }), { times: 1 })
  await button(runners(page).first(), "运行").click()
  const failure = runners(page).first().getByRole("alert")
  await expect(failure).toContainText("HTTP 503 temporarily offline [已隐藏]")
  await expect(failure).not.toContainText("sk-runtime")
  await expect(terminal(page)).toHaveCount(0)
  const created = page.waitForEvent("worker")
  await button(runners(page).last(), "运行").click()
  const closed = (await created).waitForEvent("close", { timeout: 5000 })
  await button(runners(page).last(), "停止运行").click()
  await closed
  await expect(runners(page).last()).toContainText("已停止")
  await button(runners(page).first(), "运行").click()
  await expect(terminal(page)).toContainText("ValueError: wrong value", { timeout: 10000 })
  await expect(terminal(page).locator("[data-stream=stdout]")).toHaveText("ok")
  await expect(terminal(page)).toContainText("退出码 1")
  expect(api.chats).toHaveLength(1)
})

test.describe("执行授权", () => {
  test.use({ features: { unified: false } })
  test("停止任务立即销毁运行中的 Worker，工具不回传成功", async ({ page }) => {
    let requests = 0
    await page.route(responses, route => {
      requests++
      return route.fulfill(turn("responses", [call("run_code", "loop", { language: "js", code: "while(true){}" })]))
    })
    await setup(page, 1280, "light", "编程")
    await pick(page, ["loop.js", "while(true){}"])
    const created = page.waitForEvent("worker")
    await ask(page, "执行后中止")
    const closed = (await created).waitForEvent("close", { timeout: 5000 })
    const activity = page.locator("[data-slot=run-activity]")
    await expect(activity).not.toContainText(/已运行代码片段|代码和测试均未运行/)
    await button(page, "全部停止").click()
    await closed
    await expect(page.locator("iframe[src='/runner.html']")).toHaveCount(0)
    await expect(terminal(page)).toHaveCount(0)
    await expect(activity).toContainText("待核对 · 运行代码")
    await expect(activity).not.toContainText(/已运行代码片段|代码和测试均未运行|run_code/)
    expect(requests).toBe(1)
  })
})

test.describe("站点停用", () => {
  test.use({ features: { unified: false, runCode: false } })
  test("工作任务无工具声明、无运行入口、无运行资源", async ({ page, api }) => {
    await setup(page)
    api.reply = block("js", "console.log(1)")
    await ask(page, "展示代码")
    await expect(page.locator(".aui-code-header-root")).toHaveCount(1)
    await expect(runners(page)).toHaveCount(0)
    expect(api.chats).toHaveLength(1)
    expect(api.chats[0]).not.toContain("run_code")
    expect(api.requests.filter(x => /pyodide|runner[.-]|worker-/.test(x))).toEqual([])
  })
})

test.describe("编程结果只读续问", () => {
  test.use({ features: { autoOpen: false } })
  test("退出编程后关闭模型工具，历史文件结果仍可按普通文字续问", async ({ page }) => {
    const bodies: string[] = []
    const replies = [[call("propose_change", "new", { file_id: "F1", base_version: 1, content: "console.log(4)" })],
      "历史副本可用", "普通文字答复"]
    await page.route(responses, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn("responses", replies.shift()!))
    })
    await setup(page, 1280, "light", "")
    await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
    await pick(page, ["historical.js", "console.log(9 * 11) // 历史文件正文"])
    await ask(page, "检查原始程序")
    await waitForSavedReply(page, "历史副本可用")
    await button(page, "返回聊天").click()
    await expect(button(page, "返回聊天")).toHaveCount(0)
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const settings = await selectCategory(page, "模型")
    await button(settings, "编辑模型 " + site.defaultModel).click()
    await settings.getByRole("switch", { name: /^工具调用/ }).click()
    await button(settings, "保存模型").click()
    await button(settings, "关闭").click()
    await openFile(page, "historical.js")
    await action(page, "运行").click()
    await expect(terminal(page)).toContainText("99")
    await action(page, "交给模型继续").click()
    await expect(page.getByText("普通文字答复")).toBeVisible()
    expect(bodies).toHaveLength(3)
    expect(bodies[2]).not.toMatch(/historical\.js|历史文件正文|update_plan/)
    const request = JSON.parse(bodies[2])
    expect(request.tools.map((tool: { name: string }) => tool.name)).toEqual(["web_run", "generate_image"])
    const prompt = request.input.at(-1).content
    expect(JSON.parse(prompt.slice(prompt.indexOf("{")))).toMatchObject({ stdout: "99\n", exitCode: 0 })
  })

  for (const protocol of ["chat", "responses"] as const) {
    test(protocol + " 文件结果单独发送，保留草稿和附件，不重发旧文件或提供写入权限", async ({ page }) => {
      const large = protocol === "chat"
      const bodies: string[] = []
      const source = large ? 'console.log("a".repeat(62000));console.error("b".repeat(62000))' : "console.log(13 * 17)"
      const replies = [[call("propose_change", "new", { file_id: "F1", base_version: 1, content: "console.log(4)" })],
        "请核对文件", "只读续问答复"]
      await page.route(large ? completions : responses, route => {
        bodies.push(route.request().postData()!)
        return route.fulfill(turn(protocol, replies.shift()!))
      })
      await setup(page, large ? 1280 : 390, large ? "light" : "dark", "")
      if (large) {
        await useCompletions(page)
        await setLimit(page, 120000)
        await page.getByRole("combobox", { name: /当前模型/ }).click()
        await page.getByRole("radio", { name: "中", exact: true }).click()
        await page.keyboard.press("Escape")
      }
      await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
      await pick(page, ["original.js", source + "\n// 旧文件专用文字"])
      await ask(page, "文件单独测试")
      await waitForSavedReply(page, "请核对文件")
      await pick(page, ["draft.js", "新草稿附件专用文字"])
      const draft = page.locator("[data-chat-input]")
      await draft.fill("新草稿未发送")
      await openFile(page, "original.js")
      await action(page, "运行").click()
      await expect(terminal(page)).toContainText("退出码 0")
      if (!large) await shot(page, "BE/fix1-review-390")
      await action(page, "交给模型继续").click()
      if (large) {
        const warning = page.getByRole("alertdialog", { name: "上下文过长" })
        await expect(warning).toContainText("120000")
        await button(warning, "取消").click()
        expect(bodies).toHaveLength(2)
        await expect(draft).toHaveValue("新草稿未发送")
        await action(page, "交给模型继续").click()
        await button(warning, "仍然发送").click()
      }
      await waitForSavedReply(page, "只读续问答复")
      expect(bodies).toHaveLength(3)
      expect(bodies[2]).not.toMatch(/original\.js|旧文件专用文字|draft\.js|新草稿|propose_change|write_file|run_code|仅审查附件中的差异/)
      expect(bodies[2]).toContain("只读分析用户提交的运行结果")
      const request = JSON.parse(bodies[2])
      const prompt = (request.input ?? request.messages).at(-1).content
      expect(JSON.parse(prompt.slice(prompt.indexOf("{")))).toMatchObject({
        stdout: large ? "a".repeat(62000) + "\n" : "221\n", stderr: large ? "b".repeat(62000) + "\n" : "", exitCode: 0,
      })
      await expect(draft).toHaveValue("新草稿未发送")
      await expect(page.getByText("draft.js", { exact: true })).toHaveCount(1)
    })
  }
})

test("运行输出中的文件标签原样显示并随历史再次发送", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  const literal = ':nwafu-file[本次.pdf] :nwafu-file{label="A]图.png"}'
  api.reply = block("js", "console.log(" + JSON.stringify(literal) + ")")
  await ask(page, "检验文件标签")
  await button(runners(page), "运行").click()
  await expect(terminal(page)).toContainText(literal)
  api.reply = "收到原样文本"
  await button(runners(page), "交给模型继续").click()
  await waitForSavedReply(page, api.reply)
  const prompt = JSON.parse(api.chats[1]).input.at(-1).content
  expect(JSON.parse(prompt.slice(prompt.indexOf("{"))).stdout).toEqual(literal + "\n")
  const sent = page.locator('[data-role="user"]').last()
  await expect(sent).toContainText(prompt)
  await expect(sent.locator("[data-slot=directive-text-chip]")).toHaveCount(0)
  await shot(page, "BE/fix2-literal")
  api.reply = "继续核对"
  await ask(page, "保持原样")
  await waitForSavedReply(page, api.reply)
  expect(api.chats).toHaveLength(3)
  expect(JSON.parse(api.chats[2]).input.at(-3).content).toBe(prompt)
})

test("Python 写入无效 UTF-8 后，真实工具回传与终端仍不超过 64 KiB", async ({ page }) => {
  const bodies: string[] = []
  const code = "import sys\nsys.stdout.buffer.write(b'\\xff'*32768)"
  await page.route(responses, route => {
    bodies.push(route.request().postData()!)
    return route.fulfill(turn("responses", bodies.length === 1 ? [call("run_code", "bytes", { language: "python", code })] : "已读字节"))
  })
  await setup(page, 390, "light", "")
  await page.getByRole("combobox", { name: /当前模型/ }).click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await ask(page, "验证二进制输出")
  await waitForSavedReply(page, "已读字节")
  const raw = JSON.parse(bodies[1]).input.find((item: { type?: string }) => item.type === "function_call_output")
  const result = JSON.parse(JSON.parse(raw.output).output)
  expect(result.truncated).toBe(true)
  expect(Buffer.byteLength(result.stdout)).toBe(65535)
  await page.locator("[data-slot=run-activity]").getByRole("button").first().click()
  await expect(terminal(page)).toContainText("输出已截断")
  expect(await terminal(page).locator("[data-stream=stdout]").textContent()).toBe(result.stdout)
})

test.describe("任务运行状态", () => {
  test.use({ features: { unified: false, autoOpen: false } })
  test("Python 初始化损坏时不报告程序退出或成功运行", async ({ page }) => {
    const bodies: string[] = []
    await page.route("**/pyodide/pyodide.mjs", route => route.fulfill({ body: "export const broken = 1" }))
    await page.route(responses, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn("responses", bodies.length === 1 ?
        [call("run_code", "load", { language: "python", code: "print(42)" })] : "无法执行示例"))
    })
    await setup(page, 1280, "light", "编程")
    await pick(page, ["bad.py", "print(42)"])
    await ask(page, "验证初始化")
    await waitForSavedReply(page, "无法执行示例")
    const activity = page.locator("[data-slot=run-activity]")
    await activity.getByRole("button").first().click()
    await expect(activity).toContainText("运行环境加载失败。")
    await expect(activity).not.toContainText(/已运行代码片段|代码和测试均未运行|退出码/)
    const raw = JSON.parse(bodies[1]).input.find((item: { type?: string }) => item.type === "function_call_output")
    expect(JSON.parse(raw.output)).toEqual({ ok: false, call_id: "load", output: "运行环境加载失败。" })
  })
})

test.describe("运行模块离线", () => {
  test.use({ features: { unified: false, autoOpen: false } })
  for (const [source, missing] of [
    ["回答", "code-runner"], ["文件", "code-runner"], ["回答", "terminal-block"], ["任务", "terminal-block"],
  ] as const) {
    test(source + " 缺少 " + missing + " 仍展示原文或结果", async ({ page }) => {
      await page.route("**/assets/" + missing + "-*.js", route => route.abort())
      const code = "console.log(27 * 3)" + (source === "任务" ? ';console.error("a".repeat(65537))' : "")
      const replies = source === "回答" ? [block("js", code)] : [
        source === "文件" ? [call("propose_change", "edit", { file_id: "F1", base_version: 1, content: "console.log(31)" })]
          : [call("run_code", "run", { language: "js", code })], "仍可核对",
      ]
      await page.route(responses, route => route.fulfill(turn("responses", replies.shift()!)))
      await setup(page, 1280, "light", source === "回答" ? "" : source === "文件" ? "编程" : "工作")
      if (source === "文件") await pick(page, ["test.js", code])
      await ask(page, "缺少运行组件")
      if (source === "文件") await openFile(page, "test.js")
      if (source === "任务") {
        await waitForSavedReply(page, "仍可核对")
        await page.locator("[data-slot=run-activity]").getByRole("button").first().click()
      }
      if (source === "回答" && missing === "terminal-block") await button(runners(page), "运行").click()
      const notice = page.getByRole("alert").filter({ hasText: "运行组件加载失败。" })
      await expect(notice).toBeVisible()
      if (missing === "terminal-block") {
        await expect(notice).toContainText("81")
        await expect(notice).toContainText(/退出码 0.*\d+ms/)
        if (source === "任务") await expect(notice).toContainText("输出已截断")
        else await shot(page, "BE/fix2-offline")
      }
      if (source === "回答") await expect(page.locator("[data-answer]")).toContainText(code)
      if (source === "文件") await expect(panel(page)).toContainText(code)
      await expect(page.locator("[data-chat-input]")).toBeEnabled()
    })
  }

  test("任务下载超时只显示超时，模型收到空输出与 null 退出码", async ({ page }) => {
    test.setTimeout(50_000)
    const requests: string[] = []
    await page.route("**/pyodide/pyodide.mjs", () => {})
    await page.route(responses, route => {
      requests.push(route.request().postData()!)
      return route.fulfill(turn("responses", requests.length === 1 ?
        [call("run_code", "slow", { language: "python", code: "print(42)" })] : "未取得结果"))
    })
    await setup(page, 1280, "light", "编程")
    await pick(page, ["slow.py", "print(42)"])
    await ask(page, "下载超时")
    await expect(page.getByText("未取得结果", { exact: true })).toBeVisible({ timeout: 40_000 })
    const activity = page.locator("[data-slot=run-activity]")
    await activity.getByRole("button").first().click()
    await expect(terminal(page)).toContainText("运行超时")
    await expect(activity).not.toContainText(/已运行代码片段|代码和测试均未运行|退出码 0/)
    const raw = JSON.parse(requests[1]).input.find((item: { type?: string }) => item.type === "function_call_output")
    const result = JSON.parse(JSON.parse(raw.output).output)
    expect(result).toMatchObject({ stdout: "", stderr: "", exitCode: null, reason: "timeout" })
  })
})

for (const protocol of ["responses", "chat"] as const) {
  test(protocol + " 答复收窄范围时不能执行同批带有项目原文的代码，新一轮仍可运行", async ({ page }) => {
    const requests: string[] = []
    const replies = [[call("request_user_input", "q", { scope: "question", question: "请确认范围" }),
      call("run_code", "restricted", { language: "js", code: "console.log('项目秘密材料')" })],
      [call("run_code", "allowed", { language: "js", code: "console.log(7 * 13)" })], "按附件核对完毕"]
    await page.route(protocol === "responses" ? responses : completions, route => {
      requests.push(route.request().postData()!)
      return route.fulfill(turn(protocol, replies.shift()!))
    })
    await setup(page, 1280, "light", "")
    if (protocol === "chat") await useCompletions(page)
    await button(page, "新建项目").click()
    await page.getByLabel("项目名称").fill("范围测试")
    await page.getByLabel("项目指令").fill("项目秘密材料")
    await button(page, "创建项目").click()
    await expect(page.getByRole("heading", { name: "范围测试" })).toBeVisible()
    await page.getByRole("combobox", { name: /当前模型/ }).click()
    await page.getByRole("radio", { name: "中", exact: true }).click()
    await page.keyboard.press("Escape")
    await pick(page, ["材料.txt", "保留本次附件"])
    await ask(page, "检查")
    await page.getByLabel("你的答复").fill("只采用附件")
    await button(page, "提交答复").click()
    await waitForSavedReply(page, "按附件核对完毕")
    expect(requests).toHaveLength(3)
    expect(requests[0]).toContain("项目秘密材料")
    for (const body of requests.slice(1)) {
      expect(body).not.toContain("项目秘密材料")
      expect(body).toContain("保留本次附件")
    }
    expect(requests[2]).toContain("91")
    await page.locator("[data-slot=run-activity] button").first().click()
    await expect(terminal(page)).toHaveCount(1)
    await expect(terminal(page)).toContainText("91")
  })
}

for (const explicit of [true, false]) {
  test((explicit ? "显式编程" : "单次编程草稿") + " 关闭本机工具后结果续问不追加失败消息", async ({ page, api }) => {
    await setup(page, 1280, "light", "")
    api.reply = block("js", "console.log(97)")
    await ask(page, "示例")
    await button(runners(page), "运行").click()
    await expect(terminal(page)).toContainText("97")
    const input = page.locator("[data-chat-input]")
    if (explicit) await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
    else {
      await input.fill("/code")
      await page.getByRole("option", { name: /编程/ }).click()
    }
    await input.fill("下一轮草稿")
    await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
    const settings = await selectCategory(page, "模型")
    await button(settings, "编辑模型 " + site.defaultModel).click()
    await settings.getByRole("switch", { name: /^工具调用/ }).click()
    await button(settings, "保存模型").click()
    await button(settings, "关闭").click()
    api.reply = "仅文字续问"
    await button(runners(page), "交给模型继续").click()
    if (explicit) {
      await expect(runners(page).getByRole("alert")).toHaveText("当前模型不支持任务工具，请切换模型或返回聊天。")
      await expect(page.locator('[data-role="user"]')).toHaveCount(1)
      expect(api.chats).toHaveLength(1)
    } else {
      await waitForSavedReply(page, api.reply)
      expect(api.chats).toHaveLength(2)
      expect(api.chats[1]).not.toMatch(/下一轮草稿|update_plan|run_code/)
    }
    await expect(input).toHaveValue("下一轮草稿")
    await expect(button(page, "返回聊天")).toHaveText("编程")
  })
}
