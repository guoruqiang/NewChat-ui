import { expect } from "@playwright/test"
import { home, loginLink, mockOAuth, oauthBase, reply, test } from "./mock-api"
import { testConfig } from "../../src/test/site"

test.use({ agreed: false })

for (const [width, scheme] of [[1280, "light"], [390, "dark"]] as const) {
  test(`首次使用先确认用户协议，确认前没有任何请求 ${width} ${scheme}`, async ({ page, api }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.setViewportSize({ width, height: 800 })
    const requests: string[] = []
    page.on("request", request => { if (request.url().startsWith(testConfig.apiBase)) requests.push(request.url()) })
    await page.goto(home)
    const dialog = page.getByRole("alertdialog", { name: "用户协议" })
    await expect(dialog).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByText("云端不存储")).toBeVisible()
    await expect(page.locator("html")).toHaveClass(scheme === "dark" ? /dark/ : /^(?!.*dark)/)
    await page.screenshot({ path: `test-results/R/terms-first-${width}.png`, animations: "disabled" })
    await dialog.getByText(/以部署方的规则为准/).scrollIntoViewIfNeeded()
    await expect(dialog.getByRole("button", { name: "同意并继续" })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")
    await expect(dialog).toBeVisible()
    expect(requests).toEqual([])

    await dialog.getByRole("button", { name: "同意并继续" }).click()
    const box = page.getByRole("textbox", { name: "输入问题" })
    await box.fill("你好")
    await box.press("Enter")
    await expect(page.getByText(reply)).toBeVisible()
    await expect(page.getByText("内容由 AI 生成，可能有误，请核查重要信息。")).toBeVisible()
    await page.reload()
    await expect(box).toBeVisible()
    await expect(dialog).toHaveCount(0)
    expect(api.chats).toHaveLength(1)
  })
}

test("选退出登录就删除密钥，不发任何请求", async ({ page }) => {
  const requests: string[] = []
  page.on("request", request => { if (request.url().startsWith(testConfig.apiBase)) requests.push(request.url()) })
  await page.goto(loginLink("sk-not-agreed"))
  await page.getByRole("alertdialog", { name: "用户协议" }).getByRole("button", { name: "退出登录" }).click()
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("sk-not-agreed")
  expect(requests).toEqual([])
})

test("授权登录后同样确认，部署方可以换成自己的协议", async ({ page, baseURL }) => {
  await mockOAuth(page, baseURL!)
  await page.route(oauthBase + "/oauth2/userinfo", route => route.fulfill({ json: { sub: "108", preferred_username: "xiaoyu" } }))
  await page.route(oauthBase + "/api/v1/oauth/balance", route => route.fulfill({ json: { data: { quota: 0 } } }))
  await page.route("**/config.json", route => route.fulfill({ json: {
    ...testConfig, termsUrl: "https://school.example.test/terms", oauthBase, oauthEnabled: true, oauthClientId: "browser-chat",
  } }))
  await page.goto("/")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await page.getByRole("button", { name: "使用 New API 登录" }).click()
  const dialog = page.getByRole("alertdialog", { name: "用户协议" })
  await expect(dialog.getByRole("link", { name: "查看用户协议" })).toHaveAttribute("href", "https://school.example.test/terms")
  await dialog.getByRole("button", { name: "同意并继续" }).click()
  await expect(page.getByRole("button", { name: "账户菜单" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: "账户菜单" })).toBeVisible()
  await expect(dialog).toHaveCount(0)
})

test("英文界面显示英文协议", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
  await page.goto(home)
  const dialog = page.getByRole("alertdialog", { name: "Terms of Use" })
  await expect(dialog).toContainText("Nothing is stored in the cloud.")
  await expect(dialog.getByRole("button", { name: "Log out" })).toBeVisible()
  await dialog.getByRole("button", { name: "Agree and continue" }).click()
  await expect(dialog).toHaveCount(0)
})
