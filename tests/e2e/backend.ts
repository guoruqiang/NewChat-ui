import { DatabaseSync } from "node:sqlite"
import type { Page } from "@playwright/test"
import { startBackend, type Call } from "../../src/test/backend"
import { testConfig } from "../../src/test/site"
import { site, test as base } from "./mock-api"
import { turn, type call } from "./task-fixtures"

type Answer = (call: Call, count: number) => unknown
export type Server = Awaited<ReturnType<typeof start>>

export function json(call: Call, value: object, status = 200) {
  call.res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
}
/** 按请求的协议回答文字或工具调用。 */
export function respond(target: Call, value: string | ReturnType<typeof call>[]) {
  json(target, turn(target.path === "/v1/responses" ? "responses" : "chat", value).json)
}
export const line = (value: object) => "data: " + JSON.stringify(value) + "\n\n"

async function start(config: object) {
  const chats: Call[] = []
  const images: Call[] = []
  const answers: { chat: Answer; image: Answer } = { chat: () => {}, image: () => {} }
  const backend = await startBackend(call => {
    if (call.path === "/v1/models") return json(call, { data: [site.defaultModel, "deepseek-chat"].map(id => ({ id, owned_by: "测试", supported_endpoint_types: ["openai"] })) })
    if (call.path === "/api/usage/token/") return json(call, { data: {} })
    const image = call.path.startsWith("/v1/images/")
    const list = image ? images : chats
    list.push(call)
    return answers[image ? "image" : "chat"](call, list.length)
  }, { web: "dist", config: { ...testConfig, ...config } })
  return {
    ...backend, chats, images, answers,
    /** 直接打开后端的数据库，核对临时内容有没有清空。 */
    rows() {
      const db = new DatabaseSync(backend.database, { readOnly: true })
      try { return ["jobs", "chunks"].map(table => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n)) } finally { db.close() }
    },
  }
}

// 网页、公开配置、响应头和接口都由编译好的后端提供，与镜像一致。模拟的是 New API。
export const test = base.extend<{ config: object; server: Server; site: void }>({
  config: [{}, { option: true }],
  server: async ({ config, features }, provide) => {
    const server = await start({ features, ...config })
    await provide(server)
    await server.close()
  },
  baseURL: async ({ server }, provide) => provide(server.url),
  site: [async ({ api, context, server }, provide) => {
    void api // 后注册的路由优先，必须等 api 装好。
    await context.route(server.url + "/**", route => route.continue())
    // 有后端时，浏览器不能再直接连接 New API。
    const direct: string[] = []
    await context.route(site.apiBase + "/**", route => {
      direct.push(route.request().url())
      return route.abort()
    })
    await provide()
    base.expect(direct).toEqual([])
  }, { auto: true }],
})

export type Record = { id: string; threadId: string; messageId: string; image?: string; settled?: boolean }
/** 本机待取记录。kind 为 relay 时是图片，reply-job 时是文字。 */
export async function records(page: Page, kind: "relay" | "reply-job" | "" = ""): Promise<Record[]> {
  return page.evaluate(async kind => {
    const read = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await read(indexedDB.open("keyval-store"))
    try {
      if (!db.objectStoreNames.contains("keyval")) return []
      const store = db.transaction("keyval").objectStore("keyval")
      const keys = (await read(store.getAllKeys())).map(String).filter(key => kind ? key.includes(":" + kind + ":") : /:(relay|reply-job):/.test(key))
      return await Promise.all(keys.map(key => read(store.get(key))))
    } finally { db.close() }
  }, kind)
}
