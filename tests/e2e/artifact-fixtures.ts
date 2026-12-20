import { buffer } from "node:stream/consumers"
import { expect, type Locator, type Page } from "@playwright/test"
import { openComposerMenu, selectCategory } from "./controls"
import { call } from "./task-fixtures"

export const writeFile = (name: string, id: string, content: string) => call("write_file", id, { name, content })
export const panel = (page: Page) => page.getByRole("region", { name: "成果工作区" })
export const edit = (page: Page) => panel(page).getByRole("textbox", { name: "编辑稿" })
export const history = (page: Page) => panel(page).getByRole("combobox", { name: "历史版本" })
export const button = (parent: Page | Locator, name: string) => parent.getByRole("button", { name, exact: true })
export const action = (page: Page, name: string) => button(panel(page), name)
export async function pick(page: Page, ...files: [string, string][]) {
  const chosen = page.waitForEvent("filechooser")
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "上传图片和文件" }).click()
  await (await chosen).setFiles(files.map(([name, content]) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) })))
  await expect(page.locator(".aui-attachment-tile-uploading")).toHaveCount(0)
}
export async function download(page: Page, target: Locator, name: string) {
  const next = page.waitForEvent("download")
  await target.click()
  const result = await next
  expect(result.suggestedFilename()).toBe(name)
  return buffer(await result.createReadStream())
}
export async function exportAll(page: Page) {
  await button(page, "账户菜单").click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const settings = await selectCategory(page, "数据")
  await settings.getByRole("checkbox", { name: "包含原始文件" }).check()
  const next = page.waitForEvent("download")
  await button(page, "导出全部对话").click()
  return JSON.parse((await buffer(await (await next).createReadStream())).toString())
}
export async function restoreAll(page: Page, backup: unknown) {
  await page.getByLabel("选择对话备份").setInputFiles({
    name: "备份.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
  })
  await expect(page.getByText(/已导入 1 条对话/)).toBeVisible()
}

export async function openFile(page: Page, name: string) {
  await button(page, "打开 " + name).first().click()
  await expect(panel(page)).toBeVisible()
}
export async function closeFile(page: Page) {
  await action(page, "关闭工作区").click()
  await expect(panel(page)).toHaveCount(0)
}
