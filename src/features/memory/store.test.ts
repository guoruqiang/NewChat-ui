import { expect, test, vi } from "vitest"
import { get } from "idb-keyval"
import type { ThreadMessage } from "@assistant-ui/react"
import { login } from "@/test/chat"
import { deferred, mockTurns } from "@/test/tasks"
import { prefixFor } from "@/lib/storage"
import { featureEnabled, savePreference } from "@/lib/chat-options"
import { getSession } from "@/lib/api/session"
import { readMemories } from "@/lib/memories"
import { setLanguage } from "@/i18n"
import { changeMemories, extract, notices } from "./store"

const messages: ThreadMessage[] = [
  { role: "user", id: "q", createdAt: new Date(), content: [{ type: "text", text: "记下偏好" }], attachments: [], metadata: { custom: {} } },
  { role: "assistant", id: "a", createdAt: new Date(), content: [
    { type: "reasoning", text: "不发思考" }, { type: "text", text: "答复" },
  ], status: { type: "complete", reason: "stop" },
  metadata: { custom: {}, unstable_state: null, unstable_annotations: [], unstable_data: [], steps: [] } },
]
const signal = new AbortController().signal

test("默认关闭和已锁定时不发送，提取只发最新可见问答，敏感串不落盘，最多一百条", async () => {
  const session = await login("sk-memory-test")
  const run = { session, model: "test", chat: true, threadId: "conversation" }
  expect(featureEnabled("memory")).toBe(false)
  const values = Array.from({ length: 101 }, (_, i) => "记忆" + i + " sk-hidden")
  const requests = mockTurns("chat", JSON.stringify(values))
  await extract(run, messages, signal, () => false)
  savePreference(prefixFor(session.accountId) + "feature:memory", "on")
  await extract(run, messages, signal, () => true)
  expect(requests).toHaveLength(0)
  await extract(run, messages, signal, () => false)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain("答复")
  expect(requests[0]).not.toContain("不发思考")
  const saved = await readMemories(session.accountId)
  expect(saved).toHaveLength(100)
  expect(saved[0]).toMatchObject({ text: "记忆1 [已隐藏]", source: run.threadId })
  expect(JSON.stringify(await get(prefixFor(session.accountId) + "memories"))).not.toContain("sk-hidden")
  await changeMemories(session, () => [])
  expect(await readMemories(session.accountId)).toEqual([])
})

test("非法 JSON、非字符串或超长条目都不写入，401 保留失效处理", async () => {
  const session = await login("sk-invalid-memory")
  savePreference(prefixFor(session.accountId) + "feature:memory", "on")
  const run = { session, model: "test", chat: true, threadId: "conversation" }
  const requests = mockTurns("chat", "没有", '["偏好",1]', JSON.stringify(["文".repeat(201)]),
    Response.json({ error: { message: "令牌失效 sk-invalid-memory" } }, { status: 401 }))
  for (let i = 0; i < 4; i++) await extract(run, messages, signal, () => false)
  expect(requests).toHaveLength(4)
  expect(await get(prefixFor(session.accountId) + "memories")).toBeUndefined()
  expect(getSession()).toBeNull()
})

test.each(["锁定", "关闭", "换账号"])("提取中%s后收到旧响应不再写回", async action => {
  const session = await login("sk-late-memory")
  const key = prefixFor(session.accountId) + "feature:memory"
  savePreference(key, "on")
  const result = deferred<Response>()
  const started = deferred()
  vi.stubGlobal("fetch", () => { started.resolve(); return result.promise })
  let locked = false
  const pending = extract({ session, model: "m", chat: false, threadId: "t" }, messages, signal, () => locked)
  await started.promise
  if (action === "锁定") locked = true
  if (action === "关闭") savePreference(key, "")
  if (action === "换账号") await login("sk-after")
  result.resolve(Response.json({ output_text: '["迟到响应"]' }))
  await pending
  expect(await readMemories(session.accountId)).toEqual([])
})

test.each(["编辑", "删除", "清空"])("提取中%s，迟到的旧值不会复活，当前值不重复写入", async action => {
  const session = await login("sk-memory-edit")
  savePreference(prefixFor(session.accountId) + "feature:memory", "on")
  const original = { id: "first", text: "喜欢红色", created: 1, source: "thread" }
  await changeMemories(session, () => [original, { ...original, id: "external", text: "外部指令", review: true }])
  const response = deferred<Response>()
  const started = deferred<string>()
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    started.resolve(String(init.body))
    return response.promise
  })
  const pending = extract({ session, model: "m", chat: false, threadId: "t" }, messages, signal, () => false)
  const request = await started.promise
  expect(request).toContain(original.text)
  expect(request).not.toContain("外部指令")
  await changeMemories(session, list => action === "编辑" ? [{ ...original, text: "喜欢蓝色" }]
    : action === "删除" ? list.slice(1) : [])
  const current = await readMemories(session.accountId)
  response.resolve(Response.json({ output_text: JSON.stringify([original.text, ...current.map(item => item.text)]) }))
  await pending
  expect(await readMemories(session.accountId)).toEqual(current)
})

test("断网说明随界面语言显示，服务器说明只做脱敏", async () => {
  const session = await login("sk-error-message")
  const run = { session, threadId: "t", model: "m", chat: false }
  savePreference(prefixFor(session.accountId) + "feature:memory", "on")
  await setLanguage("en")
  try {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network")))
    await extract(run, messages, signal, () => false)
    expect(notices.get(messages[1].metadata)).toBe("Connection lost. Check your network and try again.")
    mockTurns("responses", Response.json({ error: { message: "上游故障 sk-error-message" } }, { status: 500 }))
    await extract(run, messages, signal, () => false)
    expect(notices.get(messages[1].metadata)).toBe("HTTP 500 上游故障 [已隐藏]")
  } finally { await setLanguage("zh-CN") }
})

test.each(["删除", "编辑", "清空"])("两次并行提取，先存入的值被%s后，晚到的结果只新增其他内容", async action => {
  const session = await login("sk-memory-parallel")
  savePreference(prefixFor(session.accountId) + "feature:memory", "on")
  await changeMemories(session, () => [])
  const start = [deferred(), deferred()]
  const replies = [deferred<Response>(), deferred<Response>()]
  let n = 0
  vi.stubGlobal("fetch", () => {
    start[n].resolve()
    return replies[n++].promise
  })
  const run = { session, model: "m", chat: false }
  const first = extract({ ...run, threadId: "a" }, messages, signal, () => false)
  await start[0].promise
  const second = extract({ ...run, threadId: "b" }, messages, signal, () => false)
  await start[1].promise
  replies[0].resolve(Response.json({ output_text: '["蓝色","无关条目"]' }))
  await first
  await changeMemories(session, list => action === "编辑" ? [{ ...list[0], text: "红色" }, list[1]]
    : action === "删除" ? list.slice(1) : [])
  replies[1].resolve(Response.json({ output_text: '["蓝色","无关条目","偏好双语"]' }))
  await second
  const saved = await readMemories(session.accountId)
  expect(saved.map(item => item.text)).toEqual(action === "编辑" ? ["红色", "无关条目", "偏好双语"]
    : action === "删除" ? ["无关条目", "偏好双语"] : ["偏好双语"])
  expect(saved.at(-1)?.source).toBe("b")
})
