import { readFileSync } from "node:fs"
import { text } from "node:stream/consumers"
import { expect, type Locator, type Page } from "@playwright/test"
import { mockIssuer } from "../../src/test/oauth"
import { checkWidth, openComposerMenu, selectCategory, signInFromDialog } from "./controls"
import { home, mockOAuth, oauthBase, reply, site, test } from "./mock-api"

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const categories = [
  ["通用", "general", "主题"],
  ["账户", "account", "linqing@example.test"],
  ["模型", "models", "默认模型"],
  ["对话", "chat", "思考强度"],
  ["个性化", "personalization", "论文润色"],
  ["用量", "usage", "以 New API 控制台为准"],
  ["定时检查", "schedule", "仅在本页面打开时运行"],
  ["数据", "data", "项目数据"],
  ["关于", "about", "版本 " + version],
] as const

async function screenshot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  await page.screenshot({
    path: `test-results/R/${name}-${page.viewportSize()!.width}.png`, animations: "disabled", caret: "hide",
  })
}

async function fits(panel: Locator) {
  await expect(panel).toBeInViewport({ ratio: 1 })
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
}

async function openSettings(page: Page) {
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "打开对话列表" }).click()
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "设置", exact: true })
  await expect(dialog.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  return dialog
}

for (const width of [1280, 390]) {
  const mobile = width === 390
  const height = mobile ? 844 : 800
  test.describe("设置与移动端 " + width, () => {
    test.use({ viewport: { width, height }, hasTouch: mobile })
    for (const dark of [false, true]) {
      test((dark ? "深色" : "浅色") + "九个分类均能独立打开、滚动和关闭", async ({ page, api, baseURL }) => {
        await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
        const issuer = mockIssuer(new URL(oauthBase).origin, "browser-chat")
        const token = issuer.issue({ sub: "2086", preferred_username: "linqing", email: "linqing@example.test" })
        await mockOAuth(page, baseURL!, token)
        await page.route(oauthBase + "/oauth2/jwks", route => route.fulfill({ json: issuer.jwks }))
        let accountQueries = 0, tokenQueries = 0
        await page.route(site.apiBase + "/api/usage/token/", route => {
          tokenQueries++
          expect(route.request().headers().authorization).toBe("Bearer sk-from-oauth")
          return route.fulfill({ json: { data: { total_available: 3750000 } } })
        })
        await page.route(oauthBase + "/api/v1/oauth/balance", route => {
          accountQueries++
          expect(route.request().headers().authorization).toBe("Bearer mock-access")
          return route.fulfill({ json: { data: { quota: 62500000 } } })
        })
        await page.goto("/")
        await page.getByRole("button", { name: "登录", exact: true }).click()
        await signInFromDialog(page)
        await expect(page.getByRole("combobox")).toBeVisible()
        await expect.poll(() => accountQueries).toBe(1)
        const prefix = dark ? "dark-" : ""
        if (dark) {
          await expect(page.locator(".chat-empty")).toBeVisible()
          await expect(page.locator("main > div").filter({ has: page.locator(".chat-empty") })).toHaveCSS("background-color", "rgb(0, 0, 0)")
          await expect(page.locator(".chat-composer")).toHaveCSS("background-color", "rgb(33, 33, 33)")
          await expect(page.locator("[data-chat-input]")).toHaveCSS("color", "rgb(236, 236, 236)")
          await screenshot(page, "dark-home")
        }

        const input = page.getByRole("textbox", { name: "输入问题" })
        api.reply = "可以从 **选题、材料和结论** 入手。\n\n先用一句话概括研究问题，再列出支持结论的关键数据。"
        await input.fill("怎样整理一份清晰的读书笔记？")
        await input.press("Enter")
        await expect(page.locator(".aui-md strong")).toHaveText("选题、材料和结论")
        if (dark) {
          await expect(page.getByText("内容由 AI 生成，可能有误，请核查重要信息。")).toHaveCSS("color", "rgb(175, 175, 175)")
          await screenshot(page, "dark-chat")
        }
        const dialog = await openSettings(page)
        // 弹窗打开后，焦点要进到弹窗里，不能留在背后已被隐藏的账户按钮上。
        expect(await page.evaluate(() => {
          const active = document.activeElement
          return !!active?.closest("[role=dialog]") &&
            ![...document.querySelectorAll("[aria-hidden=true]")].some(el => el.contains(active))
        })).toBe(true)
        const nav = dialog.getByRole("navigation", { name: "设置分类" })
        if (mobile) {
          await expect(dialog).toHaveCSS("width", width + "px")
          await expect(dialog).toHaveCSS("height", height + "px")
          await dialog.getByRole("button", { name: "返回设置分类" }).tap()
          await screenshot(page, prefix + "settings-list")
        }
        await expect(nav.getByRole("button")).toHaveText(categories.map(([category]) => category))
        expect(api.requests.some(url => /\/(model-manager|settings-panel|data-settings|backup)-/.test(url))).toBe(false)
        if (mobile) await nav.getByRole("button", { name: "通用" }).tap()
        for (const [category, name, sample] of categories) {
          if (category !== "通用") await selectCategory(page, category)
          const region = dialog.getByRole("region", { name: category, exact: true })
          await expect(region).toContainText(sample)
          if (category === "账户") {
            await expect(region.getByRole("group", { name: "账户余额" })).toContainText("125.00")
            await expect(region.getByRole("group", { name: "令牌额度" })).toContainText("7.50")
          }
          if (mobile) await expect(nav).toBeHidden()
          else await expect(nav.getByRole("button", { name: category })).toHaveAttribute("aria-current", "page")
          if (dark) await expect(region).toHaveCSS("color", "rgb(236, 236, 236)")
          await fits(dialog)
          await fits(region)
          await checkWidth(page)
          await screenshot(page, prefix + "settings-" + name)
        }
        expect(api.requests.some(url => /\/backup-/.test(url))).toBe(false)
        for (const [name, text] of [["MIT 协议", "MIT License"], ["第三方许可", "AgentbaseAI Inc"]]) {
          const href = await dialog.getByRole("link", { name }).getAttribute("href")
          expect(await (await page.request.get(href ?? "")).text()).toContain(text)
        }
        await dialog.getByRole("button", { name: "用户协议" }).click()
        const terms = page.getByRole("dialog", { name: "用户协议" })
        await expect(terms).toContainText("软件按“现状”提供")
        await fits(terms)
        await screenshot(page, prefix + "terms")
        await terms.getByRole("button", { name: "关闭" }).click()
        const licenses = await page.request.get(await dialog.getByRole("link", { name: "第三方许可" }).getAttribute("href") ?? "")
        expect(await licenses.text()).toMatch(/AgentbaseAI Inc[\s\S]*Apache License/)
        await fits(dialog.getByRole("region", { name: "关于" }))
        await dialog.getByRole("button", { name: "关闭" }).click()
        await expect(dialog).toHaveCount(0)
        await expect(page.getByRole("button", { name: "账户菜单" })).toBeFocused()
        expect([accountQueries, tokenQueries]).toEqual([1, 1])
      })
    }
  })
}

test("设置中的默认模型与思考强度同步到选择器、刷新后仍用于新请求", async ({ page, api }) => {
  await page.goto(home)
  const dialog = await openSettings(page)
  await selectCategory(page, "模型")
  await dialog.getByRole("button", { name: /默认模型，GPT/ }).click()
  await page.getByRole("menuitemradio", { name: "DeepSeek Chat" }).click()
  await expect(dialog.getByRole("button", { name: "默认模型，DeepSeek Chat" })).toBeVisible()
  await selectCategory(page, "对话")
  await dialog.getByRole("button", { name: "默认思考强度，轻度" }).click()
  await page.getByRole("menuitemradio", { name: "高", exact: true }).click()
  await dialog.getByRole("button", { name: "保存" }).click()
  await expect(page.getByRole("combobox", { name: /DeepSeek Chat 高/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("combobox", { name: /DeepSeek Chat 高/ })).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await dialog.getByRole("button", { name: "恢复默认" }).click()
  await expect(dialog.getByRole("button", { name: "默认思考强度，轻度" })).toBeVisible()
  await dialog.getByRole("button", { name: "取消" }).click()
  await expect(page.getByRole("combobox", { name: /DeepSeek Chat 高/ })).toBeVisible()
  const input = page.getByRole("textbox", { name: "输入问题" })
  await input.fill("检查设置")
  await input.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0])).toMatchObject({ model: "deepseek-chat", reasoning: { effort: "high" } })
})

test("模型温度和强度逐项保存，刷新列表与重启后按当前模型过滤菜单和请求", async ({ page, api }) => {
  await page.goto(home)
  const dialog = await openSettings(page)
  await selectCategory(page, "对话")
  await dialog.getByRole("switch", { name: "自定义温度" }).click()
  await dialog.getByRole("slider").press("Home")
  await dialog.getByRole("button", { name: "默认思考强度，轻度" }).click()
  await page.getByRole("menuitemradio", { name: "高", exact: true }).click()
  await dialog.getByRole("button", { name: "保存" }).click()
  await expect(page.getByRole("combobox", { name: /Astra 高/ })).toBeVisible()
  await openSettings(page)
  await selectCategory(page, "模型")
  await dialog.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  await dialog.getByRole("switch", { name: "发送温度参数" }).click()
  const levels = dialog.getByRole("group", { name: "支持的思考强度" })
  await levels.getByRole("checkbox", { name: "高", exact: true }).uncheck()
  await dialog.getByRole("button", { name: "保存模型" }).click()
  const refreshed = page.waitForResponse(site.apiBase + "/v1/models")
  await dialog.getByRole("button", { name: "刷新模型列表" }).click()
  await refreshed
  await dialog.getByRole("button", { name: "关闭" }).click()
  await page.reload()
  const picker = page.getByRole("combobox", { name: /当前模型/ })
  await expect(picker).toHaveAccessibleName("当前模型 GPT-6.3 Astra 轻度")
  await picker.click()
  await expect(page.getByRole("radio", { name: "高", exact: true })).toHaveCount(0)
  await expect(page.getByRole("radio", { name: "极高" })).toBeVisible()
  await page.keyboard.press("Escape")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await dialog.getByRole("button", { name: "默认思考强度，轻度" }).click()
  await expect(page.getByRole("menuitemradio", { name: "极高" })).toBeVisible()
  await expect(page.getByRole("menuitemradio", { name: "高", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await dialog.getByRole("button", { name: "取消" }).click()
  const box = page.getByRole("textbox", { name: "输入问题" })
  await box.fill("受限模型")
  await box.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  expect(JSON.parse(api.chats[0]).reasoning).toEqual({ effort: "low", summary: "auto" })
  expect(JSON.parse(api.chats[0])).not.toHaveProperty("temperature")
  await picker.click()
  await page.getByRole("option", { name: /DeepSeek Chat/ }).click()
  await expect(picker).toHaveAccessibleName("当前模型 DeepSeek Chat 高")
  await box.fill("未覆盖模型")
  await box.press("Enter")
  await expect.poll(() => api.chats.length).toBe(2)
  expect(JSON.parse(api.chats[1])).toMatchObject({ model: "deepseek-chat", temperature: 0, reasoning: { effort: "high" } })
})

test("临时聊天对话设置也只显示当前模型支持的思考强度", async ({ page }) => {
  await page.goto(home)
  const dialog = await openSettings(page)
  await selectCategory(page, "模型")
  await dialog.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  const levels = dialog.getByRole("group", { name: "支持的思考强度" })
  for (const name of ["中", "高", "极高"]) await levels.getByRole("checkbox", { name, exact: true }).uncheck()
  await dialog.getByRole("button", { name: "保存模型" }).click()
  await dialog.getByRole("button", { name: "关闭" }).click()
  await page.getByRole("button", { name: "临时聊天", exact: true }).click()
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  await dialog.getByRole("button", { name: "默认思考强度，轻度" }).click()
  await expect(page.getByRole("menuitemradio")).toHaveText(["轻度"])
})

test("从临时聊天进入数据管理只导出已保存的对话，取消清空后草稿保留", async ({ page, api }) => {
  await page.goto(home)
  const input = page.getByRole("textbox", { name: "输入问题" })
  await expect(page.getByRole("combobox")).toBeVisible()
  await input.fill("正式笔记")
  await input.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  await page.getByRole("button", { name: "临时聊天", exact: true }).click()
  await input.fill("临时草稿")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "数据")
  const pending = page.waitForEvent("download")
  await settings.getByRole("button", { name: "导出全部对话" }).click()
  const backup = await text(await (await pending).createReadStream())
  expect(backup).toContain("正式笔记")
  expect(backup).not.toContain("临时草稿")
  expect(api.requests.some(url => /\/backup-.*\.js$/.test(url))).toBe(true)
  await settings.getByRole("button", { name: "清空本机对话记录" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click()
  await expect(input).toHaveValue("临时草稿")
})

test.describe("390 像素触屏", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" })

  test("只缩小可视视口也能输入、发送和恢复，安全区不盖住输入框", async ({ page, api }) => {
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/)
    const input = page.getByRole("textbox", { name: "输入问题" })
    const send = page.getByRole("button", { name: "发送", exact: true })
    async function keyboard(height: number, top: number) {
      await page.evaluate(({ height, top }) => {
        const viewport = window.visualViewport!
        Object.defineProperties(viewport, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: top },
        })
        document.documentElement.style.setProperty("--safe-bottom", "24px")
        viewport.dispatchEvent(new Event("resize"))
        viewport.dispatchEvent(new Event("scroll"))
      }, { height, top })
      await expect(page.locator(".chat-shell")).toHaveCSS("height", height + "px")
      await expect.poll(async () => {
        const rect = (await send.boundingBox())!
        return rect.y + rect.height
      }).toBeLessThanOrEqual(top + height - 24)
      const box = (await input.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(top)
      expect(box.y + box.height).toBeLessThanOrEqual(top + height - 24)
      await checkWidth(page)
    }
    await input.tap()
    await input.fill("第一行\n".repeat(15))
    await keyboard(325, 30)
    await send.tap()
    await expect(page.getByText(reply)).toBeVisible()
    await input.fill("第二个问题\n".repeat(14))
    await keyboard(310, 0)
    const menu = await openComposerMenu(page)
    await fits(menu)
    await expect.poll(() => menu.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(310)
    await page.keyboard.press("Escape")
    await page.getByRole("combobox").tap()
    const picker = page.locator('[data-slot="model-selector-content"]')
    await fits(picker)
    await expect.poll(() => picker.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(310)
    await page.keyboard.press("Escape")
    await expect(picker).toHaveCount(0)
    await send.tap()
    await expect.poll(() => api.chats.length).toBe(2)
    await keyboard(844, 0)
    await expect(page.getByText("内容由 AI 生成，可能有误，请核查重要信息。")).toBeInViewport({ ratio: 1 })
  })

  test("长模型名、项目、资料和操作菜单保持在屏幕内，项目能通过数据页管理", async ({ page }) => {
    const name = "田间调查" + "资料整理".repeat(14)
    const fileName = "样本" + "数据".repeat(36) + ".txt"
    await page.route(site.apiBase + "/v1/models", route => route.fulfill({
      json: { data: Array.from({ length: 20 }, (_, n) => ({ id: "gpt-" + "model-".repeat(16) + n, owned_by: name })) },
    }))
    await page.goto(home)
    const selector = page.getByRole("combobox", { name: /当前模型/ })
    await selector.tap()
    const modelPanel = page.locator('[data-slot="model-selector-content"]')
    await fits(modelPanel)
    await fits(modelPanel.locator("[cmdk-root]"))
    await screenshot(page, "dark-model-menu")
    await page.getByRole("option").first().tap()
    await checkWidth(page)
    const button = page.getByRole("button", { name: "打开对话列表" })
    await button.tap()
    const drawer = page.getByRole("dialog", { name: "NewChat-ui", exact: true })
    await drawer.getByRole("button", { name: "新建项目" }).tap()
    const create = page.getByRole("dialog", { name: "新建项目" })
    await create.getByLabel("项目名称").fill(name)
    await create.getByLabel("项目指令").fill("请概括要点")
    await create.getByLabel("添加项目文件").setInputFiles({
      name: fileName, mimeType: "text/plain", buffer: Buffer.from("田间样本数据".repeat(30)),
    })
    await expect(create.locator("summary")).toContainText(fileName)
    await fits(create)
    await screenshot(page, "dark-project")
    await create.getByRole("button", { name: "创建项目" }).tap()
    await expect(page.getByRole("heading", { name })).toBeVisible()
    await checkWidth(page)
    await button.tap()
    await fits(drawer)
    await expect(drawer.getByRole("button", { name: "设置项目 " + name })).toHaveCSS("opacity", "1")
    await screenshot(page, "dark-sidebar")
    await drawer.getByRole("button", { name: "资料库" }).tap()
    const library = page.getByRole("dialog", { name: "资料库" })
    await library.locator("summary").tap()
    await expect(library.getByText(/田间样本数据/)).toBeVisible()
    await fits(library)
    await screenshot(page, "dark-library")
    await library.getByRole("button", { name: "关闭" }).tap()
    await drawer.getByRole("button", { name: "工具" }).tap()
    const tools = page.getByRole("dialog", { name: "工具" })
    await fits(tools)
    await screenshot(page, "dark-tools")
    await tools.getByRole("button", { name: "关闭" }).tap()
    await drawer.getByRole("button", { name: "账户菜单" }).tap()
    await fits(page.getByRole("menu", { name: "账户菜单" }))
    await screenshot(page, "dark-account-menu")
    await page.getByRole("menuitem", { name: "设置", exact: true }).tap()
    const settings = await selectCategory(page, "模型")
    const choose = settings.getByRole("button", { name: /默认模型/ })
    await choose.tap()
    await fits(page.getByRole("menu"))
    await screenshot(page, "dark-default-model")
    await page.keyboard.press("Escape")
    await settings.getByRole("button", { name: /^编辑模型 / }).last().tap()
    await fits(settings.getByRole("region", { name: "编辑模型" }))
    await screenshot(page, "dark-model-edit")
    const modelName = settings.getByPlaceholder("默认显示模型 ID")
    await modelName.fill("尚未保存的模型名称")
    await selectCategory(page, "通用")
    await selectCategory(page, "模型")
    await expect(modelName).toHaveValue("尚未保存的模型名称")
    await selectCategory(page, "数据")
    const project = settings.getByRole("button", { name: "管理项目 " + name })
    await expect(project).toContainText("1 个文件")
    await fits(settings.getByRole("region", { name: "数据" }))
    await project.tap()
    const edit = page.getByRole("dialog", { name: "项目设置" })
    await edit.getByLabel("项目名称").fill("修改后的项目")
    await fits(edit)
    await edit.getByRole("button", { name: "保存项目" }).tap()
    await expect(settings.getByRole("button", { name: "管理项目 修改后的项目" })).toBeVisible()
    await checkWidth(page)
  })

  test("深色账户与设置菜单可触摸，授权余额与无限额令牌分开显示", async ({ page, baseURL }) => {
    await mockOAuth(page, baseURL!)
    await page.route(oauthBase + "/oauth2/userinfo", route =>
      route.fulfill({ json: { sub: "101", preferred_username: "小林" } }))
    await page.route(site.apiBase + "/api/usage/token/", route =>
      route.fulfill({ json: { data: { unlimited_quota: true, total_available: -2500 } } }))
    let reads = 0
    await page.route(oauthBase + "/api/v1/oauth/balance", route => {
      reads++
      return route.fulfill({ json: { data: { quota: 2500000 } } })
    })
    await page.goto("/")
    await page.getByRole("button", { name: "登录", exact: true }).tap()
    await page.getByRole("dialog", { name: "登录" }).getByRole("button", { name: "使用 New API 登录" }).tap()
    await expect(page.getByRole("combobox")).toBeVisible()
    await expect.poll(() => reads).toBe(1)
    await page.getByRole("button", { name: "打开对话列表" }).tap()
    const account = page.getByRole("button", { name: "账户菜单" })
    await expect(account).toContainText(/小林.*账户余额.*5\.00/)
    await expect(account).not.toContainText(/令牌|无额度限制/)
    await account.tap()
    const menu = page.getByRole("menu", { name: "账户菜单" })
    for (const [label, name] of [[/查看额度/, "balance"], [/帮助/, "help"]] as const) {
      await menu.getByRole("menuitem", { name: label }).tap()
      await fits(page.getByRole("menu").last())
      await screenshot(page, "dark-" + name + "-menu")
      await page.keyboard.press("Escape")
      await expect(page.getByRole("menu")).toHaveCount(1)
    }
    await menu.getByRole("menuitem", { name: "设置", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "设置", exact: true })
    for (const [category, label, name] of [
      ["通用", "主题，", "theme"], ["模型", "GPT 最低版本，", "model-filter"], ["对话", "默认思考强度，", "default-thinking"],
    ] as const) {
      if (category !== "通用") await selectCategory(page, category)
      await dialog.getByRole("button", { name: label }).tap()
      await fits(page.getByRole("menu"))
      await screenshot(page, "dark-" + name + "-menu")
      await page.keyboard.press("Escape")
      await expect(page.getByRole("menu")).toHaveCount(0)
    }
    await selectCategory(page, "账户")
    await expect(dialog.getByRole("group", { name: "账户余额" })).toContainText("5.00")
    await expect(dialog.getByRole("group", { name: "令牌额度" })).toContainText("无额度限制")
    await checkWidth(page)
    expect(reads).toBe(1)
  })

  test("触摸非当前会话的更多操作、消息复制与编辑，深色菜单不会越界", async ({ page }) => {
    await page.addInitScript(() => {
      let copied = ""
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => { copied = value },
        readText: async () => copied,
      } })
    })
    await page.goto(home)
    await expect(page.getByRole("combobox")).toBeVisible()
    const open = page.getByRole("button", { name: "打开对话列表" })
    const input = page.getByRole("textbox", { name: "输入问题" })
    for (const question of ["第一条对话", "第二条对话"]) {
      await input.fill(question)
      await input.press("Enter")
      await expect(page.getByText(reply)).toBeVisible()
      if (question === "第一条对话") {
        await open.tap()
        await page.getByRole("button", { name: "新对话" }).tap()
      }
    }
    const user = page.locator('[data-role="user"]')
    await user.getByRole("button", { name: "复制" }).tap()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("第二条对话")
    await user.getByRole("button", { name: "编辑" }).tap()
    await expect(page.getByRole("textbox", { name: "编辑问题" })).toHaveValue("第二条对话")
    await page.getByRole("button", { name: "取消" }).tap()
    await page.getByRole("button", { name: "更多", exact: true }).tap()
    await fits(page.getByRole("menu"))
    await screenshot(page, "dark-message-menu")
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await fits(await openComposerMenu(page))
    await screenshot(page, "dark-composer-menu")
    await page.keyboard.press("Escape")
    await page.getByRole("combobox").tap()
    await fits(page.locator('[data-slot="model-selector-content"]'))
    await screenshot(page, "dark-thinking-menu")
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await open.tap()
    const first = page.locator('[data-slot="aui_thread-list-item"]:visible').filter({ hasText: "第一条对话" })
    const more = first.getByRole("button", { name: "更多操作" })
    await expect(more).toHaveCSS("opacity", "1")
    await more.tap()
    await fits(page.getByRole("menu"))
    await screenshot(page, "dark-thread-menu")
    await page.getByRole("menuitem", { name: "重命名" }).tap()
    await expect(page.getByRole("textbox", { name: "重命名对话" })).toHaveValue("第一条对话")
    await checkWidth(page)
  })
})

test("切换到其他分类再返回，助手提示词和对话参数保留至保存或取消", async ({ page, api }) => {
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const prompt = "回答保持简明"
  const input = page.getByRole("textbox", { name: "输入问题" })
  await input.fill("你好")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "自定义提示词" }).click()
  const settings = page.getByRole("dialog", { name: "设置" })
  const field = settings.getByRole("textbox", { name: "系统提示词" })
  await field.fill(prompt)
  await selectCategory(page, "对话")
  await settings.getByRole("spinbutton").fill("3")
  await selectCategory(page, "通用")
  await selectCategory(page, "个性化")
  await expect(field).toHaveValue(prompt)
  await selectCategory(page, "对话")
  await expect(settings.getByRole("spinbutton")).toHaveValue("3")
  await settings.getByRole("button", { name: "取消" }).click()
  await expect(input).toHaveValue("你好")
  await input.press("Enter")
  await expect(page.getByText(reply)).toBeVisible()
  expect(api.chats[0]).not.toContain(prompt)
})
