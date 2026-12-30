import { get, set } from "idb-keyval"
import { afterEach, expect, test, vi } from "vitest"
import { configureSite, site } from "@/config/site"
import { readUsage } from "@/features/usage/store"
import { login } from "@/test/chat"
import { testConfig } from "@/test/site"
import { apiClient } from "./api/client"
import { mergeImage } from "./image-history"
import { drawImage, listImages, recoverImage, type ImageJob } from "./image-jobs"
import { chatStore, prefixFor, storage } from "./storage"
import type { ChatRequest } from "./types"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const image = "data:image/png;base64," + png
const meta = { prompt: "云", model: "test-image" }
const request = (): ChatRequest => ({ model: "test", signal: new AbortController().signal, messages: [],
  threadId: "thread", reply: { messageId: "reply", parentId: "parent" } })
const current = (account: string, id: string) => prefixFor(account) + "relay:thread:" + id
const picture = () => Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 8 } },
  { headers: { "x-job-state": "done", "x-job-type": "application/json", "x-job-status": "200" } })
const job = (keyId: string): ImageJob => ({ id: "job", threadId: "thread", parentId: "parent", messageId: "reply",
  keyId, created: 1, meta: { ...meta, job: "job" } })
afterEach(() => {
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
    if (init.method === "PUT") {
      id = url.split("/")[3].split("?")[0]
      const saved = await get(current(session.accountId, id), chatStore)
      events.push(saved && !saved.image ? "request saved" : "invalid")
      return new Response(null, { status: 202, headers: { "x-job-state": "pending" } })
    }
    if (!init.method) return picture()
    const saved = await get(current(session.accountId, id), chatStore)
    events.push(saved?.image === image && saved.counted ? "image saved" : "invalid")
    return new Response(null, { status: 204 })
  }))
  const result = await drawImage(session, request(), meta, meta, meta)
  expect(result.image).toBe(image)
  expect(events).toEqual(ok ? ["request saved", "image saved"] : ["request saved"])
  expect(result.imageMeta?.job).toBe(id)
  if (ok) {
    expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, input: 8 }])
    await storage.setItem(prefixFor(session.accountId) + "messages:thread", JSON.stringify({ messages: [
      { message: { content: [{ type: "image", providerMetadata: { newchat: result.imageMeta } }] } },
    ] }))
    expect(await get(current(session.accountId, id), chatStore)).toBeUndefined()
  } else {
    // 图片写入同步失败时，用量也必须回滚。否则刷新后重取同一个结果会多记一次。
    expect(await readUsage(session.accountId)).toEqual([])
    blocked?.mockRestore()
    const record = prefixFor(session.accountId) + "messages:thread"
    await storage.setItem(record, JSON.stringify({ headId: "reply", messages: [
      { parentId: null, message: { id: "parent", role: "user", content: [{ type: "text", text: "画图" }] } },
      { parentId: "parent", message: { id: "reply", role: "assistant", metadata: { custom: {} },
        content: [{ type: "image", image, providerMetadata: { newchat: result.imageMeta } }] } },
    ] }))
    expect(await get(current(session.accountId, id), chatStore)).toMatchObject({ id })
    const [item] = await listImages(session.accountId)
    expect(await recoverImage(session, item, request().signal)).toBe(true)
    expect(events).toEqual(["request saved", "image saved"])
    expect(JSON.parse((await get<string>(record, chatStore))!).messages[1].message.content).toHaveLength(1)
    expect(await get(current(session.accountId, id), chatStore)).toBeUndefined()
    expect(await readUsage(session.accountId)).toMatchObject([{ requests: 1, input: 8 }])
  }
})

test("原回答尚未创建时补图，重复合并不重记用量或增加图片", async () => {
  const session = await login("sk-jobs-recover")
  const id = session.accountId
  const index = current(id, "job")
  const record = prefixFor(id) + "messages:thread"
  await set(record, JSON.stringify({ headId: "parent", messages: [{ parentId: null, message: {
    id: "parent", role: "user", content: [{ type: "text", text: "画图" }],
  } }] }), chatStore)
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => init.method === "DELETE" ? new Response() : picture()))
  await set(index, job(id), chatStore)
  expect(await recoverImage(session, job(id), request().signal)).toBe(true)
  expect(await get(index, chatStore)).toBeUndefined()
  await mergeImage(id, { ...job(id), image, counted: true })
  const repo = JSON.parse((await get<string>(record, chatStore))!)
  expect(repo.headId).toBe("reply")
  expect(repo.messages[1].message).toMatchObject({ content: [{ type: "image", image }], status: { type: "complete" } })
  expect(repo.messages[1].message.content).toHaveLength(1)
  expect(await readUsage(id)).toMatchObject([{ requests: 1, input: 8 }])
})

test("文字还没取回时只放图片，状态留给文字合并时决定", async () => {
  const { accountId: id } = await login("sk-jobs-waiting")
  const record = prefixFor(id) + "messages:thread"
  await set(record, JSON.stringify({ headId: "parent", messages: [{ parentId: null, message: { id: "parent", role: "user", content: [] } }] }), chatStore)
  await set(prefixFor(id) + "reply-job:thread:reply:main", { id: "text", threadId: "thread", parentId: "parent", messageId: "reply", custom: { mode: "chat" } }, chatStore)
  await mergeImage(id, { ...job(id), image, counted: true })
  const { messages } = JSON.parse((await get<string>(record, chatStore))!)
  expect(messages[1].message).toMatchObject({ content: [{ type: "image", image }], status: { type: "incomplete" },
    metadata: { custom: { mode: "chat", replyDraft: true } } })
})

test("后端没有受理时显示原因，不改走直连，不留记录也不计用量", async () => {
  const session = await login("sk-jobs-refused")
  const send = vi.fn(async () => Response.json({ error: { message: "后端正忙" } }, { status: 503, headers: { "x-job-state": "none" } }))
  vi.stubGlobal("fetch", send)
  await expect(drawImage(session, request(), meta, meta, meta)).rejects.toMatchObject({ status: 503, message: "后端正忙" })
  expect(send).toHaveBeenCalledOnce()
  expect(await listImages(session.accountId)).toEqual([])
  expect(await readUsage(session.accountId)).toEqual([])
})

test("手填其他 API 地址不把密钥或请求发到后端", async () => {
  configureSite({ ...testConfig, backend: true }, location.origin)
  const session = await login("sk-jobs-custom")
  const custom = "https://custom.example.test"
  session.apiBase = custom
  const send = vi.fn(async () => picture())
  vi.stubGlobal("fetch", send)
  const deltas = []
  for await (const delta of apiClient.streamChat({ ...request(), imageTask: meta })) deltas.push(delta)
  expect(deltas.at(-1)?.image).toBe(image)
  expect(site.backend).toBe(true)
  expect(send).toHaveBeenCalledExactlyOnceWith(custom + "/v1/images/generations", expect.objectContaining({ redirect: "error" }))
})
