import { expect, type Page } from "@playwright/test"
import { button } from "./artifact-fixtures"
import { storage, test, waitForSavedReply } from "./mock-api"
import { ask, latch, responses, setLimit, setup, shot } from "./task-fixtures"

type Item = { type?: string; content?: string; encrypted_content?: string }
const trigger = "compaction_trigger"
/** 各项的正文，压缩结果显示为密文。 */
const inputOf = (body: string) => (JSON.parse(body).input as Item[]).map(item => item.encrypted_content ?? item.content ?? item.type)
const keyOf = (body: string) => JSON.parse(body).prompt_cache_key as string | undefined
const done = "已压缩此前的对话。"

/** 压缩请求返回“密文N”，普通提问回“回答N”，各自编号。 */
async function script(page: Page, options: { hold?: Promise<void>; fail?: () => object | undefined } = {}) {
  const compactions: string[] = [], answers: string[] = []
  await page.route(responses, async route => {
    const body = route.request().postData()!
    const list = body.includes(trigger) ? compactions : answers
    list.push(body)
    if (list === compactions) {
      expect(route.request().headers()["x-codex-beta-features"]).toBe("remote_compaction_v2")
      await options.hold
    }
    const failure = options.fail?.()
    const output = list === compactions ? { type: "compaction", id: "cmp" + list.length, encrypted_content: "密文" + list.length }
      : { type: "message", content: [{ text: "回答" + list.length }] }
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, ...failure ?? { json: { output: [output] } } })
  })
  return { compactions, answers }
}

async function talk(page: Page, ...questions: string[]) {
  for (const question of questions) {
    const count = await page.locator("[data-answer]").count()
    await ask(page, question)
    await expect(page.locator("[data-answer]")).toHaveCount(count + 1)
    await expect(button(page, "停止生成")).toHaveCount(0)
  }
}

for (const [width, theme] of [[1280, "light"], [390, "dark"]] as const) {
  test(width + " 用 /compact 压缩对话，显示已用比例，刷新后仍用压缩结果继续，原消息保留", async ({ page }) => {
    const hold = latch()
    const { compactions, answers } = await script(page, { hold: hold.ready })
    await setup(page, width, theme, "")
    await setLimit(page, 100)
    const input = page.locator("[data-chat-input]")
    await input.fill("/compact")
    await expect(page.getByText("没有匹配的命令")).toBeVisible()
    await input.press("Enter")
    await expect(input).toHaveValue("/compact")
    await expect(page.locator("[data-role=user]")).toHaveCount(0)
    await talk(page, "第一问代号蓝鲸", "第二问")
    await input.fill("/comp")
    const option = page.getByRole("option", { name: /\/compact/ })
    await expect(option).toContainText(/压缩对话 · 已用 \d+%/)
    await shot(page, "compact/menu-" + width)
    await option.click()
    await expect(page.getByText("正在压缩此前的对话…")).toBeVisible()
    await expect(input).toHaveValue("")
    await expect(button(page, "停止生成")).toBeVisible()
    await shot(page, "compact/running-" + width)
    hold.release()
    await expect(page.getByText(done)).toBeVisible()
    expect(inputOf(compactions[0])).toEqual(["第一问代号蓝鲸", "回答1", "第二问", "回答2", trigger])
    await expect(page.locator("[data-role=assistant]").last().getByRole("button")).toHaveCount(0)
    await shot(page, "compact/done-" + width)
    await expect.poll(() => storage(page, "threads")).toBeDefined()
    await expect.poll(async () => JSON.stringify(await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open("keyval-store"); r.onsuccess = () => resolve(r.result) })
      return new Promise(resolve => {
        const r = db.transaction("keyval").objectStore("keyval").getAll()
        r.onsuccess = () => { db.close(); resolve(r.result) }
      })
    }))).toContain("密文1")
    await page.reload()
    if (width === 390) await page.getByRole("button", { name: "打开对话列表" }).click()
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: /第一问/ }).first().click()
    await expect(page.getByText(done)).toBeVisible()
    await expect(page.locator("[data-role=user]").first()).toContainText("第一问代号蓝鲸")
    await ask(page, "第三问")
    await waitForSavedReply(page, "回答3")
    expect(inputOf(answers[2])).toEqual(["第一问代号蓝鲸", "第二问", "密文1", "第三问"])
    expect(keyOf(answers[2])).toBe(keyOf(compactions[0]))
  })
}

test("超过上限时自动压缩后回答，不弹提醒。重新生成沿用压缩结果，编辑被压缩的旧问题时发送原文", async ({ page }) => {
  const { compactions, answers } = await script(page)
  await setup(page, 1280, "light", "")
  await talk(page, "一".repeat(80), "短问")
  await setLimit(page, 90)
  await ask(page, "新问题")
  await expect(page.getByText("回答3")).toBeVisible()
  await expect(page.getByText(done)).toBeVisible()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  expect(compactions).toHaveLength(1)
  expect(inputOf(answers[2])).toEqual(["一".repeat(20), "短问", "密文1", "新问题"])
  await shot(page, "compact/auto-1280")
  await page.locator("[data-role=assistant]").last().getByRole("button", { name: "重新生成" }).click()
  await expect(page.getByText("回答4")).toBeVisible()
  expect(compactions).toHaveLength(1)
  expect(inputOf(answers[3])).toEqual(inputOf(answers[2]))
  await talk(page, "再问")
  expect(compactions).toHaveLength(1)
  const second = page.locator("[data-role=user]").nth(1)
  await second.hover()
  await second.getByRole("button", { name: "编辑" }).click()
  const editor = page.getByRole("textbox", { name: "编辑问题" })
  await editor.fill("改短")
  await page.getByRole("button", { name: "重新发送", exact: true }).click()
  await expect.poll(() => answers.length).toBe(6)
  expect(inputOf(answers[5])).toEqual(["一".repeat(80), "回答1", "改短"])
})

test("自动压缩期间刷新网页，回来后显示说明并可重试，重试后正常回答", async ({ page }) => {
  const hold = latch()
  const { compactions, answers } = await script(page, { hold: hold.ready })
  await setup(page, 1280, "light", "")
  await talk(page, "一".repeat(80), "短问")
  await setLimit(page, 90)
  await ask(page, "新问题")
  await expect.poll(() => compactions.length).toBe(1)
  await expect(page.getByText("正在压缩此前的对话…")).toBeVisible()
  await page.reload()
  await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: /^一一/ }).first().click()
  await expect(page.getByText("回答前先压缩此前的对话。")).toBeVisible()
  hold.release()
  await button(page, "重试").click()
  await expect(page.getByText("回答3")).toBeVisible()
  await expect(page.getByText(done)).toBeVisible()
  expect(inputOf(answers[2])).toEqual(["一".repeat(20), "短问", "密文2", "新问题"])
  await waitForSavedReply(page, "回答3")
  await page.reload()
  await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: /^一一/ }).first().click()
  await expect(page.getByText("回答3")).toBeVisible()
  await expect(page.getByText("回答前先压缩此前的对话。")).toHaveCount(0)
})

test("渠道拒绝过长请求后可压缩再发，新草稿不受影响，压缩失败时显示原因并可重试", async ({ page }) => {
  const failure = { status: 400, json: { error: { code: "request_rejected", message: "The request is too long for content moderation (code: moderation.too_long)" } } }
  const busy = { status: 400, json: { error: { message: "参数错误" } } }
  const failures: (object | undefined)[] = [undefined, undefined, failure, busy]
  const { compactions, answers } = await script(page, { fail: () => failures.shift() })
  await setup(page, 390, "light", "")
  await talk(page, "第一问", "第二问")
  await ask(page, "长问题")
  const compact = page.getByRole("button", { name: "压缩后重新发送" })
  await expect(compact).toBeVisible()
  await expect(button(page, "只保留最近几轮后重新发送")).toBeVisible()
  await shot(page, "compact/error-390")
  const input = page.locator("[data-chat-input]")
  await input.fill("新草稿")
  await compact.click()
  await expect(page.getByText("参数错误")).toBeVisible()
  await button(page, "重试").click()
  await expect(page.getByText("回答4")).toBeVisible()
  expect(inputOf(answers[3])).toEqual(["第一问", "回答1", "第二问", "回答2", "长问题"])
  expect(compactions).toHaveLength(1)
  await expect(input).toHaveValue("新草稿")
})

test("压缩失败可重试，不把旧问题填回输入框，停止后对话不变。临时聊天也能压缩", async ({ page }) => {
  const hold = latch()
  const failures: (object | undefined)[] = [undefined, { status: 400, json: { error: { message: "参数错误" } } }]
  const { compactions, answers } = await script(page, { fail: () => failures.shift() })
  await setup(page, 1280, "light", "")
  await button(page, "临时聊天").click()
  await talk(page, "第一问")
  const input = page.locator("[data-chat-input]")
  const run = async () => {
    await input.fill("/compact")
    await input.press("Enter")
  }
  await run()
  await expect(page.getByText("参数错误")).toBeVisible()
  await expect(input).toHaveValue("")
  await button(page, "重试").click()
  await expect(page.getByText(done)).toBeVisible()
  expect(compactions).toHaveLength(2)
  await talk(page, "第二问")
  expect(inputOf(answers[1])).toEqual(["第一问", "密文2", "第二问"])
  await page.unroute(responses)
  await page.route(responses, async route => { await hold.ready; await route.abort().catch(() => {}) })
  await run()
  await button(page, "停止生成").click()
  await expect(page.getByText("已停止压缩，对话没有改变。")).toBeVisible()
  hold.release()
  await page.unroute(responses)
  const later = await script(page)
  await talk(page, "第三问")
  expect(inputOf(later.answers[0])).toEqual(["第一问", "密文2", "第二问", "回答2", "第三问"])
})
