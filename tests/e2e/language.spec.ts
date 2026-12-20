import { expect } from "@playwright/test"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"
import { home, site, test } from "./mock-api"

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
        await selectCategory(page, "助手")
        await expect(field).toHaveValue("保留提示词")
        await selectCategory(page, "通用")
        await switchEnglish()
        await page.getByRole("button", { name: "Close", exact: true }).click()
        await expect(input).toHaveValue("尚未发送")
        await expect(page.getByText("留存.txt")).toBeVisible()
        await expect(page.getByText(api.reply)).toBeVisible()
        await checkWidth(page)
        expect(calls).toEqual(before)
        expect(api.requests.filter(p => /\/en-.*\.js/.test(p))).toHaveLength(1)
        await page.reload()
        await expect(page.locator("html")).toHaveAttribute("lang", "en")
        await expect(page.getByRole("combobox")).toBeVisible()
        expect(api.chats).toHaveLength(1)
      })
    }
  })
}
