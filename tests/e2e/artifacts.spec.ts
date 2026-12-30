import { expect } from "@playwright/test"
import { test, waitForSavedReply } from "./mock-api"
import { ask, call, latch, responses, selectMode, setup, shot, turn } from "./task-fixtures"
import { action, button, closeFile, download, edit, exportAll, history, openFile, panel, pick, restoreAll, writeFile } from "./artifact-fixtures"

test.use({ features: { unified: false, autoOpen: false } })

const name = "试验报告.md"
const draft = "# 三种方案汇总\n\n推荐 A，成本低。\n\n- A 方案 10 元\n- B 方案 15 元\n- C 方案待核实"
const manual = draft.replace("成本低", "价格仅供参考")
const revised = manual + "\n\n待补充 C 的报价。"
const completed = "初稿已生成，请检查报价。"
const copied = "报告副本.md"
const prompt = "根据资料生成试验报告"

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  test("编辑下载并保留对话草稿和阅读位置 " + width + color, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    const calls: string[] = []
    await page.route(responses, route => {
      calls.push(route.request().postData()!)
      return route.fulfill(turn("responses", calls.length === 1 ? [writeFile(name, "draft", draft)] : completed))
    })
    await setup(page, width, color)
    await ask(page, prompt)
    await expect(page.getByText(completed)).toBeVisible()
    await page.locator("[data-chat-input]").fill("尚未发送的提问")
    await expect(panel(page)).toHaveCount(0)
    const top = await page.locator(".chat-viewport").evaluate(e => e.scrollTop)
    await openFile(page, name)
    const box = await panel(page).boundingBox()
    expect(box?.width).toBe(width === 390 ? 390 : 576)
    await expect(edit(page)).toHaveValue(draft)
    await edit(page).fill(manual)
    await action(page, "保存修改").click()
    await expect(history(page)).toHaveValue("2")
    await action(page, "复制 " + name).click()
    await expect(panel(page).getByText("已复制")).toBeVisible()
    // Windows 剪贴板的原生行结束符是 CRLF，下载字节仍严格对照编辑器正文。
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === "win32" ? manual.replaceAll("\n", "\r\n") : manual)
    await action(page, "预览").click()
    await expect(panel(page).getByRole("heading", { name: "三种方案汇总" })).toBeVisible()
    await shot(page, "AS/workspace-" + width + "-" + color)
    expect((await download(page, action(page, "下载编辑稿"), name)).toString()).toBe(manual)
    await action(page, "编辑").click()
    await edit(page).fill("一个未保存的版本")
    await action(page, "关闭工作区").click()
    await expect(panel(page).getByText("还有修改未保存。")).toBeVisible()
    await action(page, "放弃修改").click()
    await expect(panel(page)).toHaveCount(0)
    await expect(page.locator("[data-chat-input]")).toHaveValue("尚未发送的提问")
    expect(await page.locator(".chat-viewport").evaluate(e => e.scrollTop)).toBe(top)
    expect((await download(page, button(page, "下载 " + name), name)).toString()).toBe(manual)
    expect(calls).toHaveLength(2)
  })
}

test("上传原件、指定版本修订、撤回、另存、刷新、资料库定位和备份还原", async ({ page }) => {
  const input = "原始报告，保持不变。"
  const calls: string[] = []
  let id = ""
  await page.route(responses, route => {
    const raw = route.request().postData()!
    calls.push(raw)
    if (calls.length === 2) {
      const result = JSON.parse(raw).input.find((p: { type: string }) => p.type === "function_call_output")
      id = JSON.parse(JSON.parse(result.output).output).file_id
    }
    const data = [[writeFile(name, "draft", draft)], completed,
      [call("read_file", "read-version", { file_id: id, version: 2 })],
      [call("write_file", "revise", { file_id: id, base_version: 2, content: revised })], "修订完成。"]
    return route.fulfill(turn("responses", data[calls.length - 1]))
  })
  await setup(page)
  await pick(page, [name, input])
  await ask(page, prompt)
  await waitForSavedReply(page, completed)
  expect(calls[0]).toContain(input)
  await openFile(page, name)
  await edit(page).fill(manual)
  await action(page, "保存修改").click()
  await expect(history(page)).toHaveValue("2")
  await action(page, "请模型修改").click()
  await panel(page).getByPlaceholder("需要怎样修改？").fill("标明待补充的报价")
  await action(page, "发送修改要求").click()
  await waitForSavedReply(page, "修订完成。")
  expect(calls[2]).toContain("用户指定修订此版本")
  expect(calls[2]).toContain(id)
  expect(calls[3]).toContain("价格仅供参考")
  await action(page, "加载最新版本 · v3").click()
  await expect(edit(page)).toHaveValue(revised)
  await history(page).selectOption("2")
  await action(page, "恢复此版本").click()
  await expect(history(page)).toHaveValue("4")
  await expect(edit(page)).toHaveValue(manual)
  await action(page, "另存为").click()
  await panel(page).getByPlaceholder("文件名").fill(copied)
  await action(page, "另存副本").click()
  await expect(panel(page).getByText("已另存为 " + copied)).toBeVisible()
  await closeFile(page)
  await page.reload()
  await button(page, "资料库").click()
  const library = page.getByRole("dialog", { name: "资料库" })
  expect((await download(page, button(library, "下载原件 " + name), name)).toString()).toBe(input)
  await expect(library.getByText(/对话「根据资料生成试验报告」/).first()).toBeVisible()
  await button(library, "打开 " + copied).click()
  await expect(edit(page)).toHaveValue(manual)
  await closeFile(page)
  await expect(page.getByText("修订完成。")).toBeVisible()
  const backup = await exportAll(page)
  const files = backup.conversations[0].artifacts
  expect(files[0].versions.map((v: { text: string }) => v.text)).toEqual([draft, manual, revised, manual])
  expect(files[0].versions[3]).toMatchObject({ base: 3, restoredFrom: 2 })
  expect(files[1].copiedFrom).toEqual({ id, version: 4 })
  await restoreAll(page, backup)
  await page.reload()
  await page.getByRole("navigation").getByText(prompt, { exact: true }).first().click()
  await expect(page.getByText("这是导入的只读记录。").first()).toBeVisible()
  await openFile(page, name)
  await expect(history(page)).toHaveValue("4")
  await expect(edit(page)).toHaveValue(manual)
  await history(page).selectOption("3")
  await expect(edit(page)).toHaveValue(revised)
  expect(calls).toHaveLength(5)
})

test("模型响应较晚仍保留用户编辑和模型稿，提示核对两个版本", async ({ page }) => {
  const wait = latch()
  let count = 0
  let id = ""
  await page.route(responses, async route => {
    count++
    if (count === 1) return route.fulfill(turn("responses", [writeFile(name, "draft", draft)]))
    if (count === 2) {
      const result = route.request().postDataJSON().input.find((p: { type: string }) => p.type === "function_call_output")
      id = JSON.parse(JSON.parse(result.output).output).file_id
      await wait.ready
      return route.fulfill(turn("responses", [call("write_file", "new", { file_id: id, base_version: 1, content: revised })]))
    }
    return route.fulfill(turn("responses", completed))
  })
  await setup(page)
  await ask(page, prompt)
  await openFile(page, name)
  await edit(page).fill(manual)
  await action(page, "保存修改").click()
  await expect(history(page)).toHaveValue("2")
  wait.release()
  await waitForSavedReply(page, completed)
  await expect(panel(page).getByText(/已保留两份修改/)).toBeVisible()
  await expect(edit(page)).toHaveValue(manual)
  await history(page).selectOption("3")
  await expect(edit(page)).toHaveValue(revised)
})

test("关闭临时聊天后成果和修改不留在本机", async ({ page }) => {
  let count = 0
  await page.route(responses, route => route.fulfill(turn("responses", count++ === 0 ? [writeFile(name, "temp", draft)] : completed)))
  await setup(page, 1280, "light", "")
  await button(page, "临时聊天").click()
  await selectMode(page)
  await ask(page, prompt)
  await expect(page.getByText(completed)).toBeVisible()
  await openFile(page, name)
  await expect(panel(page).getByText("临时文件")).toBeVisible()
  await edit(page).fill(manual)
  await action(page, "保存修改").click()
  await expect(history(page)).toHaveValue("2")
  await closeFile(page)
  await button(page, "退出临时聊天").click()
  await button(page, "资料库").click()
  await expect(page.getByText("暂无本机资料")).toBeVisible()
  const keys = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open("keyval-store"); r.onsuccess = () => resolve(r.result) })
    const r = db.transaction("keyval").objectStore("keyval").getAllKeys()
    return await new Promise<IDBValidKey[]>(resolve => { r.onsuccess = () => resolve(r.result) })
  })
  expect(keys.join()).not.toMatch(/:artifact|:messages:/)
})


test("长对话中打开成果后返回原阅读位置，文件下载失败可就地重试", async ({ page }) => {
  let calls = 0
  await page.route(responses, route => {
    const data = ["前文段落\n\n".repeat(55), [writeFile(name, "draft", draft)], "后文段落\n\n".repeat(45)]
    return route.fulfill(turn("responses", data[calls++]))
  })
  await setup(page)
  await ask(page, "开始")
  await waitForSavedReply(page, "前文段落\n\n".repeat(55))
  await ask(page, prompt)
  await waitForSavedReply(page, "后文段落\n\n".repeat(45))
  // 回答存好后，屏幕上的文字还在逐步显示并自动滚到底部。显示完再量位置。
  await expect(page.getByText("后文段落", { exact: true })).toHaveCount(45)
  const card = button(page, "打开 " + name)
  await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }))
  const viewport = page.locator(".chat-viewport")
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(300)
  const before = await viewport.evaluate(el => el.scrollTop)
  await openFile(page, name)
  await expect(edit(page)).toHaveValue(draft)
  await closeFile(page)
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(before)
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = object => {
      URL.createObjectURL = create
      if (object instanceof Blob) throw new Error("模拟保存失败")
      return create(object)
    }
  })
  await button(page, "下载 " + name).click()
  await expect(page.getByText(/下载失败，请重试/)).toBeVisible()
  expect((await download(page, button(page, "重试"), name)).toString()).toBe(draft)
  expect(calls).toBe(3)
})
