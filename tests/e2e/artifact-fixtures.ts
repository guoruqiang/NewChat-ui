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

export async function selectAnswer(page: Page, text: string) {
  await page.getByText(text, { exact: true }).last().evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
}

declare global {
  interface Window {
    folderMock: { text: Record<string, string>; reads: string[]; writes: string[]; permissions: string[]
      choice: "granted" | "denied"; root: number; picked: string[] }
  }
}

export const proposed = (id: string, content: string) => call("propose_change", "edit-" + id, { file_id: id, base_version: 1, content })

export async function directory(page: Page) {
  await page.addInitScript(() => {
    const mock: Window["folderMock"] = {
      text: { ".gitignore": "*.tmp.ts\n", "AGENTS.md": "请使用项目约定的单位。", "src/a.ts": "before-a\n",
        "src/b.ts": "before-b", "src/c.ts": "before-c", "src/ignored.tmp.ts": "ignored-data", "dist/main.ts": "generated-data" },
      reads: [], writes: [], permissions: [], root: 1, choice: "granted", picked: [],
    }
    window.folderMock = mock
    class Handle {
      id: number
      path: string
      kind: string
      name: string
      constructor(path: string, id: number) {
        this.id = id
        this.path = path
        this.kind = path in mock.text ? "file" : "directory"
        this.name = path.split("/").at(-1) || "demo"
      }
      async *entries() {
        const prefix = this.path ? this.path + "/" : ""
        const children = new Set(Object.keys(mock.text).filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length).split("/")[0]))
        for (const child of children) yield [child, new Handle(prefix + child, this.id)]
      }
      async requestPermission(options: { mode: string }) { mock.permissions.push(options.mode); return mock.choice }
      async getDirectoryHandle(name: string) { return new Handle(this.path ? this.path + "/" + name : name, this.id) }
      async getFileHandle(name: string) { return this.getDirectoryHandle(name) }
      async isSameEntry(original: Handle) { return original.path === this.path && original.id === this.id }
      async getFile() {
        mock.reads.push(this.path)
        return new File([mock.text[this.path]], this.name)
      }
      async createWritable() {
        let value = ""
        return {
          write: async (data: string) => { value = data },
          close: async () => { mock.writes.push(this.id + "/" + this.path); mock.text[this.path] = value },
        }
      }
    }
    // 真实句柄由浏览器结构化克隆。内存模拟对象在 IndexedDB 往返后补回原型。
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key)
      if (String(key).includes(":folder:")) request.addEventListener("success", () => {
        if (request.result?.root) Object.setPrototypeOf(request.result.root, Handle.prototype)
      })
      return request
    }
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: async (options: { mode: string }) => {
      mock.picked.push(options.mode)
      return new Handle("", mock.root)
    } })
  })
}
