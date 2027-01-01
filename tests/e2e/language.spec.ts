import { text } from "node:stream/consumers"
import { assistants } from "../../src/config/assistants"
import { testConfig } from "../../src/test/site"
import { expect, type Page } from "@playwright/test"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { home, mockOAuth, oauthBase, site, test, waitForSavedReply } from "./mock-api"

for (const width of [1280, 390]) {
  const mobile = width === 390
  test.describe("语言 " + width, () => {
    test.use({ viewport: { width, height: mobile ? 844 : 800 }, locale: "en-US", hasTouch: mobile })
    for (const colorScheme of ["light", "dark"] as const) {
      test(colorScheme + " 英文浏览器首次中文，切换保留会话、输入、附件和设置草稿，刷新保持英文", async ({ page, api }) => {
        await page.emulateMedia({ colorScheme })
        const calls: string[] = []
        page.on("request", request => {
          if (request.url().startsWith(site.apiBase)) calls.push(new URL(request.url()).pathname)
        })
        await page.goto(home)
        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN")
        const input = page.locator("[data-chat-input]")
        await expect(page.getByRole("combobox")).toBeVisible()
        await input.fill("保留历史")
        await input.press("Enter")
        await expect(page.getByText(api.reply)).toBeVisible()
        await input.fill("尚未发送")
        const choose = page.waitForEvent("filechooser")
        await (await openComposerMenu(page)).getByRole("menuitem", { name: "上传图片和文件" }).click()
        await (await choose).setFiles({ name: "留存.txt", mimeType: "text/plain", buffer: Buffer.from("附件") })
        await expect(page.getByText("留存.txt")).toBeVisible()
        await (await openComposerMenu(page)).getByRole("menuitem", { name: "自定义提示词" }).click()
        const field = page.getByRole("textbox", { name: "系统提示词" })
        await field.fill("保留提示词")
        await selectCategory(page, "通用")
        const before = [...calls]
        expect(api.requests.filter(p => /\/en-.*\.js/.test(p))).toHaveLength(0)
        const switchEnglish = async () => {
          await page.getByRole("button", { name: "语言，简体中文" }).click()
          await page.getByRole("menuitemradio", { name: "English" }).click()
          await expect(page.getByRole("heading", { name: "General" })).toBeVisible()
          await expect(page.locator("html")).toHaveAttribute("lang", "en")
        }
        await switchEnglish()
        await page.getByRole("button", { name: "Language, English" }).click()
        await page.screenshot({ path: `test-results/AM/${width}-${colorScheme}.png`, animations: "disabled" })
        await page.getByRole("menuitemradio", { name: "简体中文" }).click()
        await selectCategory(page, "个性化")
        await expect(field).toHaveValue("保留提示词")
        await selectCategory(page, "通用")
        await switchEnglish()
        await page.getByRole("button", { name: "Close", exact: true }).click()
        await expect(input).toHaveValue("尚未发送")
        await expect(page.getByText("留存.txt")).toBeVisible()
        await expect(page.getByText(api.reply)).toBeVisible()
        await checkWidth(page)
        expect(calls).toEqual(before)
        expect(api.requests.filter(p => /\/en-(?!more-).*\.js/.test(p))).toHaveLength(1)
        expect(api.requests.filter(p => /\/en-more-.*\.js/.test(p))).toHaveLength(1)
        await page.reload()
        await expect(page.locator("html")).toHaveAttribute("lang", "en")
        await expect(page.getByRole("combobox")).toBeVisible()
        expect(api.chats).toHaveLength(1)
      })
    }
  })
}

async function english(page: Page) {
  await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
}

async function settings(page: Page) {
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "Open chat history" }).click()
  await page.getByRole("button", { name: "Account menu" }).click()
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true })
  await expect(dialog.getByRole("heading", { name: "General" })).toBeVisible()
  return async (name: string) => {
    if (page.viewportSize()!.width < 768) await dialog.getByRole("button", { name: "Back to categories" }).click()
    await dialog.getByRole("navigation").getByRole("button", { name, exact: true }).click()
    const region = dialog.getByRole("region", { name, exact: true })
    await expect(region).toBeVisible()
    return region
  }
}

test("英文启动配置异常和词表加载失败均有可读回退", async ({ page }) => {
  await english(page)
  await page.route("**/config.json", route => route.fulfill({ json: { apiBase: "invalid" } }))
  await page.goto("/")
  await expect(page.getByRole("alert")).toContainText("Couldn’t load the site configuration")
  await page.route("**/en-*.js", route => route.abort())
  await page.reload()
  await expect(page.getByRole("alert")).toContainText("无法加载站点配置")
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN")
})

for (const width of [1280, 390]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`英文访客、键盘、输入法与七类设置 ${width} ${colorScheme}`, async ({ page, api }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
      await page.emulateMedia({ colorScheme })
      await english(page)
      await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, loginLabel: "校内认证", siteName: "西农问答" } }))
      await page.goto("/")
      await expect(page.getByText("Where should we begin?")).toBeVisible()
      const box = page.getByRole("textbox", { name: "Ask anything" })
      await box.fill("中文草稿")
      await page.getByRole("button", { name: "Log in", exact: true }).press("Enter")
      await expect(page.getByRole("button", { name: "校内认证" })).toBeVisible()
      await page.getByLabel("API key", { exact: true }).fill("sk-language-test")
      await page.getByRole("button", { name: "Log in with API key" }).press("Enter")
      await expect(page.getByRole("combobox")).toBeVisible()
      await expect(box).toHaveValue("中文草稿")
      await box.dispatchEvent("compositionstart")
      await box.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true })
      await box.dispatchEvent("compositionend")
      await expect(box).toHaveValue("中文草稿")
      expect(api.chats).toHaveLength(0)
      const select = await settings(page)
      const samples = { Account: "Sign-in status", Models: "Default model", Chat: "Reasoning effort",
        Personalization: "Academic editor", Data: "Chat backup", About: "Version", General: "Language" }
      for (const [name, sample] of Object.entries(samples)) {
        const region = await select(name)
        await expect(region).toContainText(sample)
        await checkWidth(page)
        expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
        if (name === "Models" || name === "Personalization") {
          await page.screenshot({ path: `test-results/AN/${name}-${width}-${colorScheme}.png`, animations: "disabled" })
        }
      }
      const region = await select("Personalization")
      await region.getByRole("button", { name: "Academic editor" }).click()
      await region.getByRole("button", { name: "Save", exact: true }).click()
      if (width === 390) await page.keyboard.press("Escape")
      await box.press("Enter")
      await expect(page.getByText(api.reply)).toBeVisible()
      await expect(page.getByText("AI-generated content may contain errors. Check important info.")).toBeVisible()
      expect(api.chats).toHaveLength(1)
      expect(api.chats[0]).toContain(assistants[0].systemPrompt)
      expect(api.chats[0]).toContain("中文草稿")
      expect(api.chats[0]).toContain("计算两个有限数字")
    })
  }
}

test("英文多密钥概况与切换使用当前语言，原文身份和草稿保留", async ({ page, baseURL }) => {
  await english(page)
  await mockOAuth(page, baseURL!)
  await page.route(oauthBase + "/api/v1/oauth/tokens", route =>
    route.fulfill({ json: { data: [{ token: "sk-language-aaaa" }, { token: "sk-language-bbbb" }] } }))
  await page.route(oauthBase + "/oauth2/userinfo", route =>
    route.fulfill({ json: { sub: "lang-user", preferred_username: "小林" } }))
  await page.route(site.apiBase + "/v1/models", route => route.fulfill({ json: { data: [{
    id: route.request().headers().authorization.endsWith("aaaa") ? site.defaultModel : "deepseek-chat",
  }] } }))
  await page.route(site.apiBase + "/api/usage/token/", route =>
    route.fulfill({ json: { data: { total_available: 500000, user_quota: { total_available: 1250000 } } } }))
  await page.goto("/auto_login")
  await expect(page.getByRole("combobox")).toBeVisible()
  await page.locator("[data-chat-input]").fill("草稿")
  const region = await (await settings(page))("Account")
  await expect(region).toContainText("小林")
  await expect(region).toContainText("2.50")
  const trigger = region.getByRole("button", { name: /Switch API key/ })
  await trigger.click()
  await expect(page.getByRole("menuitemradio").filter({ hasText: "aaaa" })).toContainText("GPT only · 1 model")
  const next = page.getByRole("menuitemradio").filter({ hasText: "bbbb" })
  await expect(next).toContainText("Other models · 1 model")
  await next.click()
  await expect(trigger).toContainText("bbbb")
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-chat-input]")).toHaveValue("草稿")
  await expect(page.getByRole("combobox")).toContainText("DeepSeek")
})

test("英文附件超限按编号移除，保留中文文件名且下一次选取会清除提示", async ({ page }) => {
  await english(page)
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, maxFileMB: 1 / 1024 } }))
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  async function upload(name: string, size: number) {
    const chosen = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "Add files or change chat settings" }).click()
    await page.getByRole("menuitem", { name: "Upload images and files" }).click()
    await (await chosen).setFiles({ name, mimeType: "text/plain", buffer: Buffer.alloc(size, 97) })
  }
  await upload("上限.txt", 2048)
  await expect(page.getByRole("alert")).toContainText("上限.txt: The per-file limit is 1 KB. This file is 2 KB.")
  await expect(page.getByRole("button", { name: "Remove 上限.txt" })).toHaveCount(0)
  await upload("正常.txt", 1024)
  await expect(page.getByRole("button", { name: "Remove 正常.txt" })).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
})

test("英文错误重试、工具、标题与追加导入保留协议、上游原文和中文正文", async ({ page }) => {
  await english(page)
  const calls: string[] = []
  await page.route(site.apiBase + "/v1/responses", route => {
    calls.push(route.request().postData()!)
    if (calls.length === 1) return route.fulfill({ status: 429, json: { error: { message: "上游过载 sk-hidden" } } })
    if (calls.length === 2) return route.fulfill({ json: { output: [
      { type: "function_call", name: "calculate", call_id: "math", arguments: '{"a":8,"b":7,"operation":"add"}' },
    ] } })
    return route.fulfill({ json: { output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "结果 15" }] },
    ] } })
  })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  const input = page.locator("[data-chat-input]")
  await input.fill("计算一下")
  await input.press("Enter")
  const error = page.getByRole("alert")
  await expect(error).toContainText("Too many requests")
  await expect(error).toContainText("HTTP 429 上游过载 [已隐藏]")
  await expect(error).not.toContainText("sk-hidden")
  await error.getByRole("button", { name: "Retry" }).click()
  await expect(page.getByText("Calculator · 15")).toBeVisible()
  await waitForSavedReply(page, "结果 15")
  expect(calls).toHaveLength(3)
  expect(calls[1]).toContain("计算两个有限数字")
  const region = await (await settings(page))("Data")
  async function download(label: string) {
    const next = page.waitForEvent("download")
    await region.getByRole("button", { name: label }).click()
    return text(await (await next).createReadStream())
  }
  const md = await download("Export current chat as Markdown")
  expect(md).toContain("## User")
  expect(md).toContain("## Assistant")
  expect(md).toContain("结果 15")
  const backup = await download("Export all chats")
  expect(backup).not.toContain("sk-browser-test")
  expect(backup).toContain("结果 15")
  const picker = page.waitForEvent("filechooser")
  await region.getByRole("button", { name: "Import backup" }).click()
  await (await picker).setFiles({ name: "备份.json", mimeType: "application/json", buffer: Buffer.from(backup) })
  await expect(region).toContainText("Imported 1 chat. Existing history was kept.")
  expect(calls).toHaveLength(3)
})
