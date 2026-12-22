import { expect, type FrameLocator, type Locator, type Page } from "@playwright/test"
import type { Phrase } from "../../src/i18n/zh-CN"

export async function selectCategory(page: Page, name: "通用" | "账户" | "模型" | "对话" | "助手" | "个性化" | "用量" | "定时检查" | "数据" | "关于", t: (key: Phrase) => string = key => key) {
  const dialog = page.getByRole("dialog", { name: t("设置"), exact: true })
  await expect(dialog).toBeVisible()
  if (page.viewportSize()!.width < 768) {
    await dialog.getByRole("button", { name: t("返回设置分类") }).click()
  }
  await dialog.getByRole("navigation", { name: t("设置分类") }).getByRole("button", { name: t(name), exact: true }).click()
  await expect(dialog.getByRole("heading", { name: t(name), exact: true })).toBeVisible()
  return dialog
}

export async function checkWidth(root: Page | FrameLocator) {
  expect(await root.locator("html").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  const overflow = await root
    .locator("main, [data-model-picker], .chat-viewport, .chat-composer, [data-role]")
    .evaluateAll((nodes) =>
      nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.tagName),
    )
  expect(overflow).toEqual([])
}

export async function openComposerMenu(page: Page, t: (key: Phrase) => string = key => key) {
  await page.getByRole("button", { name: t("添加附件或设置对话") }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  return menu
}

export async function expectUpload(page: Page, name: string | RegExp = "上传图片和文件") {
  const menu = await openComposerMenu(page)
  const upload = menu.getByRole("menuitem", { name })
  await expect(upload).toBeVisible()
  await expect(upload).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(menu).not.toBeVisible()
}

// 访客的登录入口都先打开登录弹窗，再点第一个按钮前往 New API 或授权页。
export async function signInFromDialog(page: Page, label = "使用 New API 登录") {
  const dialog = page.getByRole("dialog", { name: "登录" })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: label }).click()
}

// 「设置 → 账户」的密钥表单默认收起，点「更换 API 密钥」才展开。
export async function openKeyChange(settings: Locator) {
  await settings.getByRole("button", { name: "更换 API 密钥" }).click()
  const field = settings.getByLabel("新 API 密钥", { exact: true })
  await expect(field).toBeFocused()
  return field
}
