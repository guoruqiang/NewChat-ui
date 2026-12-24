import { get, set } from "idb-keyval"
import { afterEach, expect, test, vi } from "vitest"
import { configureSite, site } from "@/config/site"
import { readUsage } from "@/features/usage/store"
import { login } from "@/test/chat"
import { testConfig } from "@/test/site"
import { apiClient } from "./api/client"
import { mergeImage } from "./image-history"
import { pendingThreads, recoverImages, relayImage, type ImageJob } from "./image-jobs"
import { chatStore, prefixFor, storage } from "./storage"
import type { ChatRequest } from "./types"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const image = "data:image/png;base64," + png
const meta = { prompt: "云", model: "test-image" }
const request = (): ChatRequest => ({ model: "test", signal: new AbortController().signal, messages: [],
  threadId: "thread", imageReply: { messageId: "reply", parentId: "parent" } })
const current = (account: string, id: string) => prefixFor(account) + "relay:thread:" + id
const picture = () => Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 8 } },
  { headers: { "x-relay": "done", "x-relay-type": "application/json", "x-relay-status": "200" } })
const job = (keyId: string): ImageJob => ({ id: "job", threadId: "thread", parentId: "parent", messageId: "reply",
  keyId, created: 1, meta: { ...meta, job: "job" } })
const locks = (available: boolean) => Object.defineProperty(navigator, "locks", { configurable: true, value: {
  request: (_: string, _options: object, fn: (lock: object | null) => unknown) => fn(available ? {} : null),
} })
afterEach(() => {
  Reflect.deleteProperty(navigator, "locks")
  configureSite(testConfig, location.origin)
})

test.each([true, false])("记录先于提交，图片成功写入才确认删除，存储正常 %s", async ok => {
  const session = await login("sk-write-" + ok)
  const events: string[] = []
  const put = IDBObjectStore.prototype.put
  const blocked = ok ? undefined : vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, value, key) {
    if (value?.image) throw new DOMException("full", "QuotaExceededError")
    return put.call(this, value, key)
  })
  let id = ""
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "HEAD") return new Response(null, { status: 204, headers: { "x-relay": "ready" } })
    if (init.method === "POST") {
      id = url.split("/")[2]
      const saved = await get(current(session.accountId, id), chatStore)
      events.push(saved && !saved.image ? "request saved" : "invalid")
      return new Response(null, { status: 202, headers: { "x-relay": "pending" } })
    }
    if (!init.method) return picture()
    const saved = await get(current(session.accountId, id), chatStore)
    events.push(saved?.image === image && saved.counted ? "image saved" : "invalid")
    return new Response(null, { status: 204 })
  }))
  const result = await relayImage(session, request(), meta, meta, meta)
  expect(result?.image).toBe(image)
  expect(events).toEqual(ok ? ["request saved", "image saved"] : ["request saved"])
  expect(result?.imageMeta?.job).toBe(id)
  if (ok) {
    expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, input: 8 }])
    await storage.setItem(prefixFor(session.accountId) + "messages:thread", JSON.stringify({ messages: [
      { message: { content: [{ type: "image", providerMetadata: { newchat: result?.imageMeta } }] } },
    ] }))
    expect(await get(current(session.accountId, id), chatStore)).toBeUndefined()
  } else {
    // 图片写入同步失败时，用量也必须回滚。否则刷新后重取同一个结果会多记一次。
    expect(await readUsage(session.accountId)).toEqual([])
    blocked?.mockRestore()
    locks(true)
    const record = prefixFor(session.accountId) + "messages:thread"
    await storage.setItem(record, JSON.stringify({ headId: "reply", messages: [
      { parentId: null, message: { id: "parent", role: "user", content: [{ type: "text", text: "画图" }] } },
      { parentId: "parent", message: { id: "reply", role: "assistant", metadata: { custom: {} },
        content: [{ type: "image", image, providerMetadata: { newchat: result?.imageMeta } }] } },
    ] }))
    expect(await get(current(session.accountId, id), chatStore)).toMatchObject({ id })
    await recoverImages(session, "thread", request().signal, async () => {})
    expect(events).toEqual(["request saved", "image saved"])
    expect(JSON.parse((await get<string>(record, chatStore))!).messages[1].message.content).toHaveLength(1)
    expect(await get(current(session.accountId, id), chatStore)).toBeUndefined()
    expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, input: 8 }])
  }
})

test("其他标签页持锁或密钥不同均跳过。原回答尚未创建时补图，重复合并不重记用量或增加图片", async () => {
  const session = await login("sk-jobs-recover")
  const id = session.accountId
  const index = current(id, "job")
  const record = prefixFor(id) + "messages:thread"
  await set(record, JSON.stringify({ headId: "parent", messages: [{ parentId: null, message: {
    id: "parent", role: "user", content: [{ type: "text", text: "画图" }],
  } }] }), chatStore)
  const refresh = vi.fn(async () => {})
  const run = () => recoverImages(session, "thread", request().signal, refresh)
  const send = vi.fn(async (_url: string, init: RequestInit) => init.method === "DELETE" ? new Response() : picture())
  vi.stubGlobal("fetch", send)
  await set(index, job("different"), chatStore)
  locks(true)
  await run()
  await set(index, job(id), chatStore)
  locks(false)
  await run()
  expect(send).not.toHaveBeenCalled()
  locks(true)
  await run()
  expect(refresh).toHaveBeenCalledOnce()
  expect(await get(index, chatStore)).toBeUndefined()
  await mergeImage(id, { ...job(id), image, counted: true })
  const repo = JSON.parse((await get<string>(record, chatStore))!)
  expect(repo.headId).toBe("reply")
  expect(repo.messages[1].message.content).toMatchObject([{ type: "image", image }])
  expect(await readUsage(id)).toMatchObject([{ requests: 1, input: 8 }])
})

test("手填其他 API 地址不把密钥或请求发到中继", async () => {
  configureSite({ ...testConfig, imageRelay: true }, location.origin)
  const session = await login("sk-jobs-custom")
  const custom = "https://custom.example.test"
  session.apiBase = custom
  const send = vi.fn(async () => picture())
  vi.stubGlobal("fetch", send)
  const deltas = []
  for await (const delta of apiClient.streamChat({ ...request(), imageTask: meta })) deltas.push(delta)
  expect(deltas.at(-1)?.image).toBe(image)
  expect(site.imageRelay).toBe(true)
  expect(send).toHaveBeenCalledExactlyOnceWith(custom + "/v1/images/generations", expect.objectContaining({ redirect: "error" }))
})

test("只列出本密钥下仍取得到、且没有被其他标签页占用的会话，最近的在前", async () => {
  const session = await login("sk-pending")
  const owner = session.keyId ?? session.accountId
  const minutes = (n: number) => Date.now() - n * 60_000
  const add = (id: string, values: Partial<ImageJob>) => {
    const item = { ...job(owner), id, threadId: "of-" + id, created: minutes(1), ...values }
    return set(prefixFor(session.accountId) + "relay:" + item.threadId + ":" + id, item, chatStore)
  }
  const query = vi.fn(async () => ({ held: [{ name: "nwafu:relay:busy" }, { name: "other" }], pending: [] }))
  Object.defineProperty(navigator, "locks", { configurable: true, value: { query } })
  expect(await pendingThreads(session)).toEqual([])
  expect(query).not.toHaveBeenCalled()
  await add("older", { created: minutes(69) })
  await add("latest", {})
  await add("expired", { created: minutes(71) })
  await add("foreign", { keyId: "another-key" })
  await add("busy", {})
  expect(await pendingThreads(session)).toEqual(["of-latest", "of-older"])
})
