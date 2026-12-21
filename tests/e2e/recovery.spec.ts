import { expect, type Page } from "@playwright/test"
import { selectCategory } from "./controls"
import { home, mockOAuth, oauthBase, site, test, waitForSavedReply } from "./mock-api"
import { ask, call, completions, latch, question, responses, selectMode, setup, shot, turn, useCompletions } from "./task-fixtures"

test.use({ features: { unified: false } })

const prompt = "整理已核实的公开数据"
const recovered = "已复用检索结果并完成整理。"
const resume = "从已保存步骤继续"
const search = site.apiBase + "/v1/alpha/search"
const web = (id: string) => call("web_run", id, { search_query: [{ q: "价格资料" }] })

async function reopen(page: Page, title = prompt) {
  await page.reload()
  await page.getByText(title, { exact: true }).first().click()
}

async function confirm(page: Page) {
  await page.getByRole("button", { name: resume }).click()
  await expect(page.getByText(/可能再次消耗额度/)).toBeVisible()
  await page.getByRole("button", { name: "确认恢复" }).evaluate((el: HTMLButtonElement) => { el.click(); el.click() })
}

async function record(page: Page) {
  return page.evaluate(async () => {
    function read<T>(req: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      const store = db.transaction("keyval").objectStore("keyval")
      const keys = await read(store.getAllKeys())
      const key = keys.find(k => String(k).includes(":messages:"))
      if (key === undefined) return ""
      return await read(store.get(key)) as string
    } finally { db.close() }
  })
}

for (const width of [1280, 390]) for (const color of ["light", "dark"] as const) {
  const protocol = color === "light" ? "responses" : "chat"
  test("无结束事件保留片段，刷新确认后复用搜索结果 " + protocol + width, async ({ page }) => {
    const requests: string[] = []
    let searches = 0
    await page.route(search, route => {
      searches++
      return route.fulfill({ json: { output: "原始价格数据", results: [{ title: "公告", url: "https://example.test/price" }] } })
    })
    await page.route(protocol === "responses" ? responses : completions, route => {
      requests.push(route.request().postData()!)
      if (requests.length === 1) return route.fulfill(turn(protocol, [web("first")]))
      if (requests.length === 2) {
        const data = protocol === "responses" ? { type: "response.output_text.delta", delta: "待核对的段落" }
          : { choices: [{ delta: { content: "待核对的段落" } }] }
        return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify(data) + "\n\n" })
      }
      return route.fulfill(turn(protocol, requests.length === 3 ? [web("different")] : recovered))
    })
    await setup(page, width, color)
    if (protocol === "chat") await useCompletions(page)
    await ask(page, prompt)
    await expect(page.getByRole("button", { name: resume })).toBeVisible()
    await expect(page.getByText("待核对的段落", { exact: true })).toBeVisible()
    await expect.poll(() => record(page)).toContain("interrupted")
    if (width === 1280) await reopen(page)
    await expect(page.getByText("待核对的段落", { exact: true })).toBeVisible()
    expect(requests).toHaveLength(2)
    await page.getByRole("button", { name: resume }).click()
    await expect(page.getByText(/可能再次消耗额度/)).toBeVisible()
    await shot(page, "AR/resume-" + width + "-" + color)
    await page.getByRole("button", { name: "确认恢复" }).evaluate((el: HTMLButtonElement) => { el.click(); el.click() })
    await expect(page.getByText(recovered)).toBeVisible()
    await waitForSavedReply(page, recovered)
    expect(searches).toBe(1)
    expect(requests).toHaveLength(4)
    expect(requests[2]).toContain("原始价格数据")
    expect(requests[2]).toContain("待核对的段落")
    expect(requests[3]).toContain("different")
    await expect(page.getByRole("button", { name: resume })).toHaveCount(0)
    const repo = JSON.parse(await record(page))
    expect(repo.messages).toHaveLength(3)
    expect(repo.messages[1].parentId).toBe(repo.messages[2].parentId)
  })
}

test("等待时刷新不自动重发，两个标签页只有一个获准恢复", async ({ page, context }) => {
  const hold = latch()
  let count = 0
  let resumed = ""
  await context.route(responses, async route => {
    if (!count++) return route.fulfill(turn("responses", [question]))
    resumed = route.request().postData()!
    await hold.ready
    return route.fulfill(turn("responses", recovered))
  })
  await setup(page)
  await ask(page, prompt)
  await expect(page.getByRole("button", { name: "确认并继续" })).toBeVisible()
  await expect.poll(() => record(page)).toContain("允许联网核实价格吗")
  const first = JSON.parse(await record(page))
  expect(first.messages).toHaveLength(2)
  expect(JSON.stringify(first)).not.toContain("sk-browser-test")
  await reopen(page)
  await expect(page.getByRole("button", { name: resume })).toBeVisible()
  await expect(page.getByRole("button", { name: "确认并继续" })).toHaveCount(0)
  const another = await context.newPage()
  await another.goto(home)
  await another.getByText(prompt, { exact: true }).first().click()
  await expect(another.getByRole("button", { name: resume })).toBeVisible()
  expect(count).toBe(1)
  await confirm(page)
  await expect.poll(() => count).toBe(2)
  expect(resumed).toContain("允许联网核实价格吗")
  expect(JSON.parse(resumed).tools).not.toContainEqual(expect.objectContaining({ name: "web_run" }))
  await confirm(another)
  await expect(another.getByText(/其他页面正在处理/)).toBeVisible()
  expect(count).toBe(2)
  hold.release()
  await waitForSavedReply(page, recovered)
  await another.close()
})


test("OAuth 同账号切换同模型的另一密钥可以看旧记录，不能继续未完成任务", async ({ page, baseURL }) => {
  await mockOAuth(page, baseURL!, undefined, { unified: false })
  await page.route(oauthBase + "/api/v1/oauth/tokens", route =>
    route.fulfill({ json: { data: [{ token: "sk-test-aaaa" }, { token: "sk-test-bbbb" }] } }))
  await page.route(oauthBase + "/oauth2/userinfo", route =>
    route.fulfill({ json: { sub: "recovery-user", preferred_username: "测试" } }))
  await page.route(site.apiBase + "/v1/models", route => route.fulfill({ json: { data: [{ id: site.defaultModel }] } }))
  await page.route(site.apiBase + "/api/usage/token/", route =>
    route.fulfill({ json: { data: { total_available: 500000, user_quota: { total_available: 1250000 } } } }))
  let count = 0
  await page.route(responses, route => {
    count++
    return route.fulfill({ contentType: "text/event-stream",
      body: 'data: {"type":"response.output_text.delta","delta":"保留的内容"}\n\n' })
  })
  await page.goto("/auto_login")
  await expect(page.getByRole("combobox")).toBeVisible()
  await selectMode(page)
  await ask(page, prompt)
  await expect(page.getByRole("button", { name: resume })).toBeVisible()
  await page.getByRole("button", { name: "账户菜单" }).click()
  await page.getByRole("menuitem", { name: "设置", exact: true }).click()
  const trigger = (await selectCategory(page, "账户")).getByRole("button", { name: /切换 API 密钥/ })
  await trigger.click()
  await page.getByRole("menuitemradio").filter({ hasText: "bbbb" }).click()
  await expect(trigger).toContainText("bbbb")
  await page.keyboard.press("Escape")
  await expect(page.getByText("保留的内容")).toBeVisible()
  await expect(page.getByText(/无法继续原任务/)).toBeVisible()
  await expect(page.getByRole("button", { name: resume })).toHaveCount(0)
  expect(await record(page)).not.toMatch(/sk-test|mock-access/)
  expect(count).toBe(1)
})
