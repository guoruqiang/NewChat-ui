import { createServer, type Server, type ServerResponse } from "node:http"
import { expect, type Page } from "@playwright/test"
import { createRelay } from "../../scripts/image-relay"
import { testConfig } from "../../src/test/site"
import { openComposerMenu } from "./controls"
import { home, loginLink, site, storage, test } from "./mock-api"
import { ask, call, responses, setup, turn } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const servers: Server[] = []
function listen(server: Server) {
  servers.push(server)
  return new Promise<string>(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    if (address && typeof address !== "string") resolve("http://127.0.0.1:" + address.port)
  }))
}
test.afterEach(() => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() }
})

const prompt = "一棵小树"
const draw = call("generate_image", "one", { prompt })
const answer = { data: [{ b64_json: png }], usage: { input_tokens: 1, output_tokens: 9 } }
const thread = (page: Page) => page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: prompt })
const picture = (page: Page) => page.getByRole("img", { name: "生成的图像" })
async function records(page: Page) {
  return page.evaluate(async () => {
    function read<T>(req: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await read(indexedDB.open("keyval-store"))
    try {
      if (!db.objectStoreNames.contains("keyval")) return []
      const store = db.transaction("keyval").objectStore("keyval")
      return await Promise.all((await read(store.getAllKeys())).filter(k => String(k).includes(":relay:")).map(k => read(store.get(k))))
    } finally { db.close() }
  })
}

async function fixture(page: Page, scenario: string) {
  const calls: string[] = []
  const paths: string[] = []
  const pending: ServerResponse[] = []
  const chats: string[] = []
  let closed = false
  let offline = false
  let direct = 0
  const url = await listen(createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      expect(req.headers.authorization).toBeUndefined()
      return res.writeHead(401, { "content-type": scenario === "wrong" ? "text/html" : "application/json" }).end("{}")
    }
    for await (const _ of req) { /* 接收完整请求体 */ }
    calls.push(req.url!)
    expect(req.headers.authorization).toBe("Bearer sk-browser-test")
    pending.push(res)
    res.once("close", () => { if (!res.writableFinished) closed = true })
  }))
  const relay = createRelay(url, { wait: 100, jobs: scenario === "full" ? 0 : 10 })
  const relayUrl = await listen(createServer((req, res) => { if (!relay.handle(req, res)) res.writeHead(404).end() }))
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, imageRelay: true } }))
  await page.route("**/relay/**", async route => {
    const request = route.request()
    const { pathname, search } = new URL(request.url())
    paths.push(request.method() + " " + pathname + search)
    expect(search).not.toContain("sk-")
    if (scenario === "missing") return route.fulfill({ status: 404 })
    if (offline && request.method() === "GET") return route.abort()
    const response = await route.fetch({ url: relayUrl + pathname + search })
    return route.fulfill({ response })
  })
  await page.route(responses, route => {
    chats.push(route.request().postData()!)
    return route.fulfill(turn("responses", chats.length === 1 ? [draw] : "已经画好"))
  })
  await page.route(site.apiBase + "/v1/images/*", route => {
    direct++
    return route.fulfill({ json: answer })
  })
  await setup(page, 1280, "light", "")
  if (scenario === "temporary") await page.getByRole("button", { name: "临时聊天" }).click()
  if (scenario === "agent") await (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" }).click()
  await ask(page, prompt)
  return {
    relay, calls, paths, pending, chats, setOffline(value: boolean) { offline = value },
    finish() { pending[0].writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer)) },
    get closed() { return closed }, get direct() { return direct },
  }
}

for (const scenario of ["refresh", "agent", "switch", "offline", "stop", "temporary"]) {
  test("中继取回同一张图片并释放内存 " + scenario, async ({ page }) => {
    const server = await fixture(page, scenario)
    await expect.poll(() => server.calls.length).toBe(1)
    const local = await records(page)
    if (scenario === "temporary") expect(local).toEqual([])
    else {
      expect(local).toHaveLength(1)
      expect(JSON.stringify(local)).not.toContain("sk-browser-test")
    }
    if (scenario === "refresh" || scenario === "agent") {
      await page.reload()
      await thread(page).click()
      await expect(page.getByText("正在取回图片")).toBeVisible()
    }
    if (scenario === "switch") await page.getByRole("button", { name: "新对话" }).click()
    if (scenario === "offline") {
      server.setOffline(true)
      await expect.poll(() => server.paths.filter(path => path.startsWith("GET")).length).toBeGreaterThan(1)
    }
    if (scenario === "stop") {
      await page.getByRole("button", { name: "停止生成" }).click()
      await expect.poll(() => server.closed).toBe(true)
    } else {
      server.finish()
      if (scenario === "switch") await thread(page).click()
      if (scenario === "offline") {
        server.setOffline(false)
        await page.evaluate(() => dispatchEvent(new Event("online")))
      }
      await expect(picture(page)).toHaveCount(1)
      await expect(picture(page)).toHaveAttribute("src", "data:image/png;base64," + png)
      if (scenario === "agent") {
        await expect(page.getByRole("button", { name: "从已保存步骤继续" })).toBeVisible()
        const repo = await storage(page, "messages:" + local[0].threadId)
        const parts = repo.messages.find((m: { message: { id: string } }) => m.message.id === local[0].messageId).message.content
        const state = parts.find((p: { name: string }) => p.name === "task").data
        expect(state.calls[0]).toMatchObject({ id: "one", phase: "completed", output: "已生成 img1" })
        expect(state.uncertain).not.toContain("generate_image")
      }
    }
    await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
    await expect.poll(() => records(page)).toEqual([])
    expect(server.calls).toEqual(["/v1/images/generations"])
    expect(server.direct).toBe(0)
    if (scenario !== "stop") {
      const usage = await storage(page, "usage")
      expect(usage.filter((u: { model: string }) => u.model === "gpt-image-2.6-flare")).toMatchObject([{ output: 9, requests: 1 }])
    }
  })
}

for (const scenario of ["missing", "wrong", "full"]) {
  test("中继确认未受理后只直连一次 " + scenario, async ({ page }) => {
    const server = await fixture(page, scenario)
    await expect(picture(page)).toHaveCount(1)
    expect(server.calls).toHaveLength(0)
    expect(server.direct).toBe(1)
    expect(await records(page)).toEqual([])
    expect(server.relay.usage()).toEqual({ jobs: 0, bytes: 0 })
  })
}

test("切换密钥不提交或取回原图，切回原密钥能重连", async ({ page }) => {
  const server = await fixture(page, "key")
  await expect.poll(() => server.calls.length).toBe(1)
  await page.goto(loginLink("sk-another-test"))
  await page.reload()
  await expect(page.getByRole("combobox")).toBeVisible()
  await expect(thread(page)).toHaveCount(0)
  expect(server.relay.usage().jobs).toBe(1)
  server.finish()
  await page.goto(home)
  await page.reload()
  await thread(page).click()
  await expect(picture(page)).toHaveCount(1)
  expect(server.calls).toHaveLength(1)
  await expect.poll(server.relay.usage).toEqual({ jobs: 0, bytes: 0 })
})

test("刷新后删除正在取回的会话，中断上游并清空记录", async ({ page }) => {
  const server = await fixture(page, "remove")
  await expect.poll(() => server.calls.length).toBe(1)
  await page.reload()
  await thread(page).click()
  await expect(page.getByText("正在取回图片")).toBeVisible()
  const row = page.locator('[data-slot="aui_thread-list-item"]').filter({ hasText: prompt })
  await row.hover()
  await row.getByRole("button", { name: "更多操作" }).click()
  await page.getByRole("menuitem", { name: "删除", exact: true }).click()
  await page.getByRole("button", { name: "确认删除" }).click()
  await expect.poll(() => server.closed).toBe(true)
  await expect.poll(() => records(page)).toEqual([])
  expect(server.calls).toHaveLength(1)
  expect(server.relay.usage()).toEqual({ jobs: 0, bytes: 0 })
})
