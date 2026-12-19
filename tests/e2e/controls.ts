import { expect, type FrameLocator, type Page } from "@playwright/test"

export async function selectCategory(page: Page, name: "通用" | "账户" | "模型" | "对话" | "助手" | "数据" | "关于") {
  const dialog = page.getByRole("dialog", { name: "设置", exact: true })
  await expect(dialog).toBeVisible()
  if (page.viewportSize()!.width < 768) {
    await dialog.getByRole("button", { name: "返回设置分类" }).click()
  }
  await dialog.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name, exact: true }).click()
  await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible()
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

export async function openComposerMenu(page: Page) {
  await page.getByRole("button", { name: "添加附件或设置对话" }).click()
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
