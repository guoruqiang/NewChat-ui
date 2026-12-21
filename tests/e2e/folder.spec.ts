import { expect, type Page } from "@playwright/test"
import { site, test, waitForSavedReply } from "./mock-api"
import { openComposerMenu, selectCategory } from "./controls"
import { ask, call, completions, responses, setup, shot, turn, useCompletions } from "./task-fixtures"
import { action, button, closeFile, download, exportAll, openFile, panel, pick, restoreAll } from "./artifact-fixtures"

declare global {
  interface Window {
    folderMock: { text: Record<string, string>; reads: string[]; writes: string[]; permissions: string[]
      choice: "granted" | "denied"; root: number; picked: string[] }
  }
}

const prompt = "请检查项目入口"
const done = "已准备文件修改。"
const proposed = (id: string, content: string) => call("propose_change", "edit-" + id, { file_id: id, base_version: 1, content })

async function directory(page: Page) {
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

test.use({ features: { autoOpen: false } })

for (const protocol of ["responses", "chat"] as const) {
  test("打开目录、按编号读取、刷新授权、冲突和补丁 " + protocol, async ({ page, api }) => {
    const mobile = protocol === "chat"
    const calls: string[] = []
    const replies = [
      [call("list_files", "list", {}), call("read_file", "read", { file_id: "F1", version: 1 })],
      [proposed("F1", "after-a\n"), proposed("F2", "after-b"), proposed("F3", "after-c")], done, "下一问普通回答",
    ]
    await page.route(mobile ? completions : responses, route => {
      calls.push(route.request().postData()!)
      return route.fulfill(turn(protocol, replies[calls.length - 1]))
    })
    await directory(page)
    await setup(page, mobile ? 390 : 1280, mobile ? "dark" : "light", "")
    if (mobile) await useCompletions(page)
    const plain = await openComposerMenu(page)
    await expect(plain.getByText("打开文件夹")).toHaveCount(0)
    await plain.getByRole("menuitemcheckbox", { name: "编程" }).click()
    const menu = await openComposerMenu(page)
    await shot(page, "BD/menu-" + protocol)
    expect(api.requests.some(path => /\/(folder|patch|review-dialog)-/.test(path))).toBe(false)
    await menu.getByRole("menuitem", { name: "打开文件夹" }).click()
    await expect(page.locator("summary")).toContainText("已读取 AGENTS.md")
    await expect(page.locator("summary")).toContainText("3 个文件")
    await page.locator("summary").click()
    await shot(page, "BD/read-" + protocol)
    expect(await page.evaluate(() => window.folderMock)).toMatchObject({
      reads: [".gitignore", "AGENTS.md", "src/a.ts", "src/b.ts", "src/c.ts"], picked: ["readwrite"], permissions: [], writes: [],
    })
    expect(calls).toHaveLength(0)
    await ask(page, prompt)
    await waitForSavedReply(page, done)
    expect(calls).toHaveLength(3)
    expect(calls[0]).toContain("请使用项目约定的单位。")
    expect(calls[0]).not.toMatch(/src\/[abc]\.ts/)
    expect(calls[1]).toContain("src/a.ts")
    expect(calls[1]).toContain("F1")
    expect(calls[1]).toContain("can_propose")
    expect(calls[0]).not.toMatch(/before-|ignored-data|generated-data|folderMock|directoryHandle|sk-browser-test/)
    expect(calls[1]).toContain("before-a")
    expect(calls[1]).not.toMatch(/before-b|before-c/)
    await expect(page.locator("summary")).toHaveCount(0)
    await openFile(page, "src/a.ts")
    await expect(panel(page)).toContainText("副本已保存")
    await expect(action(page, "下载补丁")).toBeDisabled()
    await expect(action(page, "写回文件夹")).toHaveCount(0)
    await action(page, "接受 src/a.ts").click()
    await panel(page).getByRole("group", { name: "文件树" }).getByRole("button").filter({ hasText: "b.ts" }).click()
    await action(page, "接受 src/b.ts").click()
    await expect(panel(page)).toContainText("已接受 2/3 个文件")
    await expect(action(page, "写回文件夹")).toBeVisible()
    const result = await download(page, action(page, "下载补丁"), "changes.patch")
    expect(result.toString()).toBe("diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-before-a\n+after-a\n" +
      "diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,1 +1,1 @@\n-before-b\n\\ No newline at end of file\n+after-b\n\\ No newline at end of file\n")
    await page.reload()
    if (mobile) await button(page, "打开对话列表").click()
    await button(page.getByRole("navigation"), prompt).click()
    await openFile(page, "src/b.ts")
    await expect(action(page, "写回文件夹")).toBeVisible()
    expect(await page.evaluate(() => window.folderMock)).toMatchObject({ reads: [], permissions: [], writes: [], picked: [] })
    await page.evaluate(() => { window.folderMock.choice = "denied" })
    await action(page, "写回文件夹").click()
    await expect(panel(page)).toContainText("未取得文件夹写入权限。")
    expect(await page.evaluate(() => window.folderMock.reads)).toEqual([])
    await page.evaluate(() => { window.folderMock.choice = "granted"; window.folderMock.text["src/b.ts"] = "outside" })
    await action(page, "写回文件夹").click()
    await expect(panel(page)).toContainText("src/a.ts · 已写回")
    await expect(panel(page)).toContainText("src/b.ts · 文件已更改或不存在，未覆盖。")
    expect(await page.evaluate(() => window.folderMock)).toMatchObject({
      reads: ["src/a.ts", "src/a.ts", "src/b.ts"], permissions: ["readwrite", "readwrite"], writes: ["1/src/a.ts"],
      text: { "src/a.ts": "after-a\n", "src/b.ts": "outside", "src/c.ts": "before-c" },
    })
    await shot(page, "BD/write-" + protocol)
    await closeFile(page)
    if (!mobile) {
      const data = await exportAll(page)
      expect(JSON.stringify(data)).not.toMatch(/请使用项目约定的单位。|requestPermission|directoryHandle|"original":\{"id"|folderMock/)
      await restoreAll(page, data)
      await page.reload()
      await button(page.getByRole("navigation"), prompt).first().click()
      await expect(page.getByText("这是导入的只读记录。")).toBeVisible()
      await openFile(page, "src/a.ts")
      await expect(action(page, "下载补丁")).toBeEnabled()
      await expect(action(page, "写回文件夹")).toHaveCount(0)
      await closeFile(page)
    }
    await button(page, "返回聊天").click()
    await ask(page, "另一轮")
    await waitForSavedReply(page, "下一问普通回答")
    expect(calls).toHaveLength(4)
    expect(calls[3]).not.toMatch(/请使用项目约定的单位。|before-|propose_change/)
  })
}

test.describe("手动编程", () => {
  test.use({ features: { autoOpen: false, unified: false } })
  test("只读选择剥离一层根目录，修改只能下载", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "showDirectoryPicker", { value: undefined })
      const click = HTMLInputElement.prototype.click
      HTMLInputElement.prototype.click = function () {
        if (!this.webkitdirectory) return click.call(this)
        const files = ["demo/AGENTS.md", "demo/src/a.ts", "demo/node_modules/x.js"].map(path => {
          const file = new File([path.endsWith("md") ? "只读指令" : "orig\n"], path.split("/").at(-1)!)
          return Object.defineProperty(file, "webkitRelativePath", { value: path })
        })
        Object.defineProperty(this, "files", { value: files })
        this.dispatchEvent(new Event("change"))
      }
    })
    const calls: string[] = []
    await page.route(responses, route => {
      calls.push(route.request().postData()!)
      return route.fulfill(turn("responses", [[call("list_files", "list", {})], [proposed("F1", "new\n")], done][calls.length - 1]))
    })
    await setup(page, 390, "light", "编程")
    await (await openComposerMenu(page)).getByText("打开文件夹").click()
    await expect(page.locator("summary")).toContainText("此浏览器只能读取，修改请下载")
    await shot(page, "BD/readonly")
    await ask(page, prompt)
    await waitForSavedReply(page, done)
    expect(calls).toHaveLength(3)
    expect(calls[0]).toContain("只读指令")
    expect(calls[0]).not.toContain("src/a.ts")
    expect(calls[1]).toContain("src/a.ts")
    expect(calls.join()).not.toMatch(/demo\/|node_modules/)
    await openFile(page, "src/a.ts")
    await action(page, "接受 src/a.ts").click()
    await expect(panel(page)).toContainText("已接受 1/1 个文件")
    await expect(action(page, "写回文件夹")).toHaveCount(0)
    const result = await download(page, action(page, "下载补丁"), "changes.patch")
    expect(result.toString()).toBe("diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-orig\n+new\n")
  })
})

for (const english of [true, false]) test(english ? "英文菜单上传差异，保留主草稿" : "/review 粘贴补丁，保留主草稿", async ({ page }) => {
  const body = "--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-old\n+new\n"
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", calls.length === 1 ? "main.ts:1 — 空值问题 — 检查返回值" : "恢复后仍为只读审查"))
  })
  if (english) {
    await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
    await directory(page)
  }
  await setup(page, english ? 1280 : 390, english ? "dark" : "light", "")
  const input = page.locator("[data-chat-input]")
  const menu = async () => {
    await button(page, english ? "Add files or change chat settings" : "添加附件或设置对话").click()
    return page.getByRole("menu")
  }
  await (await menu()).getByRole("menuitemcheckbox", { name: english ? "Code" : "编程" }).click()
  const dialog = page.getByRole("dialog", { name: english ? "Review changes" : "审查改动" })
  if (english) {
    await input.fill("保留草稿")
    await page.evaluate(() => { window.folderMock.text["src/binary.ts"] = "\u0000" })
    await (await menu()).getByText("Open folder").click()
    await expect(page.locator('[aria-live="polite"] summary')).toContainText(/Skipped 1 item$/)
    await button(page, "Remove folder").click()
    await (await menu()).getByText("Review changes").click()
    await dialog.getByLabel("Upload patch").setInputFiles({ name: "rename.diff", mimeType: "text/plain", buffer: Buffer.from(body) })
    await expect(dialog.getByRole("textbox")).toHaveValue(body)
  } else {
    await input.fill("保留草稿 /review")
    await page.getByRole("option", { name: /审查改动/ }).click()
    await dialog.getByRole("textbox").fill(body)
  }
  await shot(page, english ? "BD/review-en" : "BD/review-zh")
  await button(dialog, english ? "Start review" : "开始审查").click()
  await waitForSavedReply(page, "main.ts:1 — 空值问题 — 检查返回值")
  expect(calls).toHaveLength(1)
  expect(calls[0]).toContain("文件:行 — 问题 — 建议")
  expect(calls[0]).toContain(english ? "rename.diff" : "changes.patch")
  expect(calls[0]).toContain("+new")
  expect(calls[0]).toContain("list_files")
  expect(calls[0]).not.toMatch(/propose_change|write_file|保留草稿/)
  await expect(input).toHaveValue(/^保留草稿\s*$/)
  if (!english) {
    await page.setViewportSize({ width: 1280, height: 800 })
    const backup = await exportAll(page)
    expect(backup.conversations[0].messages[0].message.metadata.custom).toEqual({ reviewDiff: true })
    await restoreAll(page, backup)
    await page.reload()
    await page.getByRole("navigation").getByRole("button", { name: /请审查附件/ }).first().click()
    await expect(page.getByText("这是导入的只读记录。")).toBeVisible()
    await expect(button(page, "返回聊天")).toBeVisible()
    await button(page, "重新生成").click()
    await waitForSavedReply(page, "恢复后仍为只读审查")
    expect(calls).toHaveLength(2)
    expect(calls[1]).toContain("changes.patch")
    expect(calls[1]).toContain("list_files")
    expect(calls[1]).not.toMatch(/propose_change|write_file/)
  }
})

test("退出编程后备份审查，恢复后用中强度重新生成仍只读，下一问恢复普通工作工具", async ({ page }) => {
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", ["初次审查", "中强度复核", "普通工作回答"][calls.length - 1]))
  })
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await (await openComposerMenu(page)).getByText("审查改动").click()
  const dialog = page.getByRole("dialog", { name: "审查改动" })
  await dialog.getByRole("textbox").fill("--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-old\n+new\n")
  await button(dialog, "开始审查").click()
  await waitForSavedReply(page, "初次审查")
  await button(page, "返回聊天").click()
  await expect(button(page, "返回聊天")).toHaveCount(0)
  const backup = await exportAll(page)
  expect(backup.conversations[0].custom?.mode).toBeUndefined()
  expect(backup.conversations[0].messages[0].message.metadata.custom).toEqual({ reviewDiff: true })
  await restoreAll(page, backup)
  await page.reload()
  await page.getByRole("navigation").getByRole("button", { name: /请审查附件/ }).first().click()
  await expect(page.getByText("这是导入的只读记录。")).toBeVisible()
  await page.getByRole("combobox", { name: /当前模型/ }).click()
  await page.getByRole("radio", { name: "中", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(button(page, "返回聊天")).toHaveText("工作 · 中")
  await button(page, "重新生成").click()
  await waitForSavedReply(page, "中强度复核")
  expect(calls).toHaveLength(2)
  expect(JSON.parse(calls[1]).reasoning.effort).toBe("medium")
  expect(calls[1]).toContain("仅审查附件中的差异")
  expect(calls[1]).toContain("changes.patch")
  expect(calls[1]).toContain("list_files")
  expect(calls[1]).not.toMatch(/propose_change|write_file/)
  await ask(page, "普通工作提问")
  await waitForSavedReply(page, "普通工作回答")
  expect(calls).toHaveLength(3)
  expect(calls[2]).toContain("write_file")
  expect(calls[2]).not.toContain("仅审查附件中的差异")
})

test("临时聊天不保存授权、目录和副本，只允许已接受的本地路径写回", async ({ page }) => {
  await directory(page)
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", calls.length === 1 ? [proposed("F1", "临时附件修改"), proposed("F2", "临时目录修改")] : done))
  })
  await setup(page, 1280, "dark", "")
  await button(page, "临时聊天").click()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await (await openComposerMenu(page)).getByText("打开文件夹").click()
  await expect(page.locator("summary")).toContainText("已读取 AGENTS.md")
  await pick(page, ["note.js", "附件原始内容"])
  await ask(page, prompt)
  await expect(page.getByText(done)).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[0]).toContain("附件原始内容")
  expect(calls[0]).not.toContain("before-a")
  await openFile(page, "note.js")
  await action(page, "接受 note.js").click()
  await expect(panel(page)).toContainText("已接受 1/2 个文件")
  await expect(action(page, "写回文件夹")).toHaveCount(0)
  await panel(page).getByRole("group", { name: "文件树" }).getByRole("button").filter({ hasText: "a.ts" }).click()
  await action(page, "接受 src/a.ts").click()
  await action(page, "写回文件夹").click()
  await expect(panel(page)).toContainText("src/a.ts · 已写回")
  expect(await page.evaluate(() => window.folderMock.writes)).toEqual(["1/src/a.ts"])
  await closeFile(page)
  await button(page, "退出临时聊天").click()
  const keys = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open("keyval-store"); r.onsuccess = () => resolve(r.result) })
    const item = db.transaction("keyval").objectStore("keyval").getAllKeys()
    return new Promise<IDBValidKey[]>(resolve => { item.onsuccess = () => { db.close(); resolve(item.result) } })
  })
  expect(keys.join()).not.toMatch(/:folder:|:artifact:|:messages:/)
})

test("移除、切会话和重新选择同名目录不延续旧组的写回授权", async ({ page }) => {
  await directory(page)
  const calls: string[] = []
  const turns = [[proposed("F1", "first")], done, "其他对话", [proposed("F1", "second")], "第二批已完成"]
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", turns[calls.length - 1]))
  })
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  const open = async () => {
    await (await openComposerMenu(page)).getByText("打开文件夹").click()
    await expect(page.locator("summary")).toContainText("已读取 AGENTS.md")
  }
  await open()
  await button(page, "移除文件夹").click()
  await expect(page.locator("summary")).toHaveCount(0)
  await open()
  await ask(page, prompt)
  await waitForSavedReply(page, done)
  await openFile(page, "src/a.ts")
  await action(page, "接受 src/a.ts").click()
  await expect(action(page, "写回文件夹")).toBeVisible()
  await closeFile(page)
  await open()
  await button(page, "新对话").click()
  await expect(page.locator("summary")).toHaveCount(0)
  await ask(page, "普通会话问题")
  await waitForSavedReply(page, "其他对话")
  expect(calls[2]).not.toMatch(/项目约定|src\/a.ts|before-a/)
  await button(page.getByRole("navigation"), prompt).click()
  await expect(button(page, "返回聊天")).toBeVisible()
  await expect(page.locator("summary")).toHaveCount(0)
  await page.evaluate(() => { window.folderMock.root = 2 })
  await open()
  await ask(page, "另一组")
  await waitForSavedReply(page, "第二批已完成")
  await openFile(page, "src/a.ts")
  await expect(panel(page)).toContainText("已接受 1/1 个文件")
  await expect(action(page, "写回文件夹")).toHaveCount(0)
  await closeFile(page)
  await button(page, "打开 src/a.ts").last().click()
  await action(page, "接受 src/a.ts").click()
  await action(page, "写回文件夹").click()
  await expect(panel(page)).toContainText("src/a.ts · 已写回")
  expect(await page.evaluate(() => window.folderMock.writes)).toEqual(["2/src/a.ts"])
  expect(calls).toHaveLength(5)
})

test("取消、拒绝目录授权后不触发只读选择或请求，超限的审查附件不截断提交", async ({ page, api }) => {
  await page.addInitScript(() => {
    let count = 0
    Object.defineProperty(window, "showDirectoryPicker", { value: async () => {
      throw new DOMException("", count++ === 0 ? "AbortError" : "NotAllowedError")
    } })
  })
  await setup(page, 1280, "light", "")
  let picks = 0
  page.on("filechooser", () => picks++)
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  for (const text of ["已取消打开文件夹。", "无法打开文件夹，请检查读取权限。"]) {
    await (await openComposerMenu(page)).getByText("打开文件夹").click()
    await expect(page.getByRole("alert")).toContainText(text)
    await expect(page.locator("summary")).toHaveCount(0)
  }
  await (await openComposerMenu(page)).getByText("审查改动").click()
  const dialog = page.getByRole("dialog", { name: "审查改动" })
  await dialog.getByRole("textbox").fill("a".repeat(60001))
  await button(dialog, "开始审查").click()
  await expect(dialog).toContainText("补丁过长，请缩短后再审查。")
  expect(picks).toBe(0)
  expect(api.chats).toHaveLength(0)
})

test("根指令计入用量和预检，取消预警或误选补丁都不丢审查草稿", async ({ page }) => {
  const calls: string[] = []
  await directory(page)
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", "审查成功"))
  })
  await setup(page, 1280, "light", "")
  await (await openComposerMenu(page)).getByText("对话设置").click()
  const settings = await selectCategory(page, "模型")
  await button(settings, "编辑模型 " + site.defaultModel).click()
  await settings.getByRole("spinbutton", { name: "上下文上限（字符）" }).fill("40")
  await button(settings, "保存模型").click()
  await button(settings, "关闭").click()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await page.evaluate(() => { window.folderMock.text = { "AGENTS.md": "字".repeat(39) + "🌲" } })
  await (await openComposerMenu(page)).getByText("打开文件夹").click()
  await expect(page.locator("summary")).toContainText("已读取 AGENTS.md")
  await expect(page.locator("summary")).not.toContainText("接受后可手动写回")
  await expect(page.locator("[data-slot=context-display-trigger]")).toHaveAccessibleName("约 40 / 40 字符")
  await ask(page, "主草稿")
  const warning = page.getByRole("alertdialog", { name: "上下文过长" })
  await expect(warning).toContainText("约有 43 个字符")
  await button(warning, "取消").click()
  await button(page, "移除文件夹").click()
  await (await openComposerMenu(page)).getByText("审查改动").click()
  const dialog = page.getByRole("dialog", { name: "审查改动" })
  const body = "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-1\n+2\n"
  const upload = dialog.getByLabel("上传补丁")
  await upload.setInputFiles({ name: "keep.patch", mimeType: "text/plain", buffer: Buffer.from(body) })
  await expect(dialog.getByRole("textbox")).toHaveValue(body)
  await upload.setInputFiles({ name: "invalid.diff", mimeType: "text/plain", buffer: Buffer.from([0xff]) })
  await expect(dialog.getByRole("alert")).toContainText("请选择有效的")
  await expect(dialog).toContainText("keep.patch")
  await expect(dialog.getByRole("textbox")).toHaveValue(body)
  await button(dialog, "开始审查").click()
  await button(warning, "取消").click()
  await expect(dialog.getByRole("textbox")).toHaveValue(body)
  await expect(button(dialog, "开始审查")).toBeEnabled()
  expect(calls).toHaveLength(0)
  await button(dialog, "开始审查").click()
  await button(warning, "仍然发送").click()
  await waitForSavedReply(page, "审查成功")
  expect(calls).toHaveLength(1)
  expect(calls[0]).toContain("keep.patch")
  await expect(dialog).toHaveCount(0)
  await expect(page.locator("[data-chat-input]")).toHaveValue("主草稿")
})

test("项目读取失败保留审查草稿，读取期间关闭弹窗则中止发送", async ({ page, api }) => {
  await setup(page, 1280, "light", "")
  await button(page.getByRole("navigation"), "新建项目").click()
  await page.getByLabel("项目名称").fill("审查项目")
  await button(page, "创建项目").click()
  await expect(page.getByRole("heading", { name: "审查项目" })).toBeVisible()
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await (await openComposerMenu(page)).getByText("审查改动").click()
  const dialog = page.getByRole("dialog", { name: "审查改动" })
  await dialog.getByRole("textbox").fill("-original\n+updated")
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get
    let fail = true
    IDBObjectStore.prototype.get = function (key) {
      if (!String(key).endsWith(":projects")) return get.call(this, key)
      if (fail) { fail = false; throw new DOMException("unavailable") }
      const request = get.call(this, key)
      request.addEventListener("success", event => {
        event.stopImmediatePropagation()
        document.body.dataset.waiting = "yes"
        window.addEventListener("release", () => request.onsuccess!.call(request, event), { once: true })
      })
      return request
    }
  })
  await button(dialog, "开始审查").click()
  await button(page.getByRole("alertdialog", { name: "无法读取项目资料" }), "取消").click()
  await expect(dialog.getByRole("textbox")).toHaveValue("-original\n+updated")
  await button(dialog, "开始审查").click()
  await expect(page.locator("body")).toHaveAttribute("data-waiting", "yes")
  await button(dialog, "取消").click()
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("release")))
  await (await openComposerMenu(page)).getByText("审查改动").click()
  await expect(dialog.getByRole("textbox")).toHaveValue("")
  await expect(page.locator("[data-role=user]")).toHaveCount(0)
  expect(api.chats).toHaveLength(0)
})

test("大目录文件树可滚动，旧代码附件的密钥不会随补丁下载", async ({ page }) => {
  await directory(page)
  const calls: string[] = []
  await page.route(responses, route => {
    calls.push(route.request().postData()!)
    return route.fulfill(turn("responses", calls.length === 1 ? [proposed("F1", "const api = 1\n")] : done))
  })
  await setup(page, 1280, "dark", "")
  await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "编程" }).click()
  await page.evaluate(() => {
    window.folderMock.text = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["src/x" + i + ".js", "file " + i]))
  })
  await (await openComposerMenu(page)).getByText("打开文件夹").click()
  await expect(page.locator("summary")).toContainText("32 个文件")
  await pick(page, ["main.js", "const api = 'sk-test-fixture'\n"])
  await ask(page, prompt)
  await waitForSavedReply(page, done)
  await openFile(page, "main.js")
  const tree = panel(page).getByRole("group", { name: "文件树" })
  await expect(tree).toContainText("33 个文件")
  expect(await tree.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect(action(page, "接受 main.js")).toBeInViewport()
  await action(page, "接受 main.js").click()
  let downloads = 0
  page.on("download", () => downloads++)
  await action(page, "下载补丁").click()
  await expect(panel(page).getByRole("alert")).toContainText("补丁包含密钥，已取消下载。")
  expect(downloads).toBe(0)
  await shot(page, "BD/fix1-tree")
})
