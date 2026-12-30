import { get, keys, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { authStore } from "@/features/auth/auth-store"
import { exportConversations, importConversations } from "@/features/export/backup"
import { chatStore, clearChatStorage, createChatStorage, prefixFor } from "@/lib/storage"
import { login } from "@/test/chat"
import { add, call, collectTask, deferred, mockTurns, taskInput, turn } from "@/test/tasks"
import { Checkpoint, interruptedContent } from "./checkpoint"
import { busyError, claimRecovery, keyMatches, resumable, restoreState, scopeError, scopeOf, signatureOf } from "./recovery"
import { initialState, type TaskState } from "./state"

async function persistent() {
  const input = await taskInput()
  input.persistent = true
  input.threadId = crypto.randomUUID()
  const account = input.session.accountId
  await clearChatStorage(account)
  const prefix = prefixFor(account)
  const storage = createChatStorage(account)
  await storage.initialize(input.threadId, { custom: { mode: "work" } })
  const key = prefix + "messages:" + input.threadId
  await set(key, JSON.stringify({ headId: "question", messages: [{ parentId: null, message: input.messages[0] }] }), chatStore)
  const read = async () => (await get<string>(key, chatStore)) ?? ""
  return { input, key, prefix, read, storage, account }
}

function feed() {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const started = deferred()
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller } })
  vi.stubGlobal("fetch", vi.fn(async () => {
    started.resolve()
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
  }))
  const send = (delta?: string) => stream.enqueue(new TextEncoder().encode("data: " +
    JSON.stringify(delta ? { type: "response.output_text.delta", delta } : { type: "response.completed" }) + "\n\n"))
  return { started: started.promise, stream, send }
}

test("后端受理后正文放慢写入，约 1 MiB 的会话 4 秒内 10 段最多写一次，工具变化仍立即写入", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const { input, key, read } = await persistent()
  const old = { ...input.messages[0], id: "old", content: [{ type: "text", text: "旧".repeat(1 << 20) }] }
  await set(key, JSON.stringify({ headId: "question", messages: [{ parentId: null, message: old }, { parentId: "old", message: input.messages[0] }] }), chatStore)
  const put = vi.spyOn(IDBObjectStore.prototype, "put")
  let answer = ""
  const state: TaskState = { ...initialState(input), scope: "测试" }
  const checkpoint = new Checkpoint({ state, stop() {}, warnStorage() {},
    snapshot: () => ({ content: [{ type: "data", name: "task", data: state }, { type: "text", text: answer }] }) } as never)
  try {
    const writes = async () => { await vi.advanceTimersByTimeAsync(50); return put.mock.calls.length }
    checkpoint.update()
    await vi.waitFor(async () => expect(await read()).toContain(state.id))
    for (const relaxed of [false, true]) {
      if (relaxed) checkpoint.relax()
      await vi.advanceTimersByTimeAsync(5000)
      const before = await writes()
      for (let i = 0; i < 10; i++) {
        answer += "段"
        checkpoint.update()
        await vi.advanceTimersByTimeAsync(400)
        await vi.waitFor(async () => { if (!relaxed) expect(await read()).toContain(answer) })
      }
      const count = await writes() - before
      if (relaxed) expect(count).toBeLessThanOrEqual(1)
      else expect(count).toBe(10)
    }
    state.events.push({ kind: "call", at: Date.now() } as never)
    checkpoint.update()
    await vi.waitFor(async () => expect(await read()).toContain("段".repeat(20)))
  } finally {
    await checkpoint.finish()
    put.mockRestore()
    vi.useRealTimers()
  }
})

test("冻结、进入后台和连续分片保存部分内容，恢复连接后在原位置正常完成", async () => {
  const { input, read } = await persistent()
  const { started, send, stream } = feed()
  const first = deferred()
  const pending = collectTask(input, state => { if (state.outputBytes) first.resolve() })
  await started
  send("半段")
  await first.promise
  document.dispatchEvent(new Event("freeze"))
  await vi.waitFor(async () => expect(await read()).toContain("半段"))
  const saved = JSON.parse(await read())
  expect(saved.messages).toHaveLength(2)
  expect(saved.messages[1].message.content[0].data).toMatchObject({ phase: "interrupted", uncertain: ["model"] })
  document.dispatchEvent(new Event("visibilitychange"))
  send("节流")
  send("片段")
  await vi.waitFor(async () => expect(await read()).toContain("半段节流片段"))
  send("末尾")
  send()
  stream.close()
  expect((await pending).state.phase).toBe("completed")
  const final = JSON.parse(await read())
  expect(final.messages).toHaveLength(2)
  expect(final.headId).toBe(saved.headId)
  expect(final.messages[1].message.content[0].data.phase).toBe("completed")
  expect(JSON.stringify(final)).toContain("半段节流片段末尾")
  expect(fetch).toHaveBeenCalledTimes(1)
})

test.each(["离线", "退出", "换号", "主动停止", "删除", "清空"] as const)("%s 时中断流，历史按账号和会话隔离", async reason => {
  const { input, read, account, storage } = await persistent()
  const controller = new AbortController()
  input.request.signal = controller.signal
  const { started, send, stream } = feed()
  const first = deferred()
  const pending = collectTask(input, state => { if (state.outputBytes) first.resolve() })
  await started
  send("前半部分")
  await first.promise
  window.dispatchEvent(new Event("pagehide"))
  await vi.waitFor(async () => expect(await read()).toContain("前半部分"))
  const other = prefixFor("other") + "messages:untouched"
  await set(other, "其他账号", chatStore)
  switch (reason) {
    case "离线": stream.error(new TypeError("offline")); break
    case "主动停止": controller.abort(); break
    case "换号": await login("sk-other-account"); break
    case "退出": await authStore.signOut({ clearLocalData: false }); break
    case "删除": await storage.delete(input.threadId); break
    case "清空": await authStore.signOut({ clearLocalData: true }); break
  }
  const result = await pending
  if (reason === "清空" || reason === "删除") {
    expect(await read()).toBe("")
    if (reason === "清空") expect((await keys<string>(chatStore)).some(k => k.startsWith(prefixFor(account)))).toBe(false)
  } else {
    expect(result.state.phase).toBe(reason === "主动停止" ? "cancelled" : "interrupted")
    expect(result.state.uncertain).toEqual(["model"])
    expect(await read()).toContain("前半部分")
    expect(await read()).not.toContain("sk-task-fixture")
  }
  expect(await get(other, chatStore)).toBe("其他账号")
  expect(fetch).toHaveBeenCalledTimes(1)
})

test("写入失败明确标记，仍保留内存结果，临时聊天完全不写检查点", async () => {
  const { input, read } = await persistent()
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError") })
  const bodies = mockTurns("responses", [add], "计算结果", "临时结果")
  const result = await collectTask(input)
  expect(result.state).toMatchObject({ storageFailed: true, phase: "completed" })
  expect(result.content.at(-1)).toMatchObject({ text: "计算结果" })
  expect(await read()).not.toContain("计算结果")
  expect(put).toHaveBeenCalled()
  put.mockClear()
  const temp = await collectTask({ ...input, temporary: true })
  expect(temp.state.storageFailed).toBeUndefined()
  expect(temp.state.phase).toBe("completed")
  expect(put).toHaveBeenCalledExactlyOnceWith([
    { day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), model: "test", threadId: "", requests: 1, input: 0, output: 0, reasoning: 0 },
  ], prefixFor(input.session.accountId) + "usage")
  expect(bodies).toHaveLength(3)
})

test("无结束事件后改用新编号重复生图时复用图片，额度和调用预算继续累计", async () => {
  const input = await taskInput("responses", { enabledTools: ["image_generation"], imageModel: "gpt-image-1" })
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  const draw = (id: string) => call("generate_image", id, { prompt: "兰花" })
  const bodies = mockTurns("responses", [draw("draw")], Response.json({ data: [{ b64_json: png }] }),
    new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }), [draw("again")], "图片已保存")
  const prev = await collectTask(input)
  expect(prev.state.phase).toBe("interrupted")
  expect(prev.state.calls[0].phase).toBe("completed")
  const next = await collectTask({ ...input, messageId: "new", recovery: { ...prev, release() {} } })
  expect(next.state.phase).toBe("completed")
  expect(next.state.calls[1].reusedFrom).toBe("draw")
  expect(next.content.filter(p => p.type === "image")).toHaveLength(1)
  expect(next.state.requests).toBe(4)
  expect(bodies).toHaveLength(5)
  expect(await signatureOf("generate_image", '{"a":1,"b":2}')).toBe(await signatureOf("generate_image", '{"b":2, "a":1}'))
})

test("断开时未完成的生图标待核对且不允许自动重做，已停止的子任务不会显示成功", async () => {
  const input = await taskInput("responses", { enabledTools: ["image_generation"], imageModel: "gpt-image-1" })
  const state = initialState(input)
  state.scope = await scopeOf(input)
  state.calls.push({ id: "call", name: "generate_image", phase: "running", started: Date.now() })
  state.agents.push({ id: "A1", callId: "call", task: "清点", inputs: [], sourceIds: [], phase: "running", created: Date.now(),
    answer: "", calls: [], sources: [] })
  const content = interruptedContent([], state)
  const saved = content[0].type === "data" ? content[0].data as TaskState : state
  expect(saved.uncertain).toEqual(["generate_image"])
  expect(saved.agents[0].phase).toBe("interrupted")
  const bodies = mockTurns("responses", "请核对")
  const next = await collectTask({ ...input, messageId: "new", recovery: { state: saved, content, release() {} } })
  expect(next.state.phase).toBe("completed")
  expect(JSON.parse(bodies[0]).tools).not.toContainEqual(expect.objectContaining({ name: "generate_image" }))
  expect(bodies).toHaveLength(1)
})

test("恢复核对账号、密钥、项目、父消息、模型、模式、协议和资料，拒绝陈旧分支", async () => {
  const { input, storage, read, key } = await persistent()
  const { session } = input
  const state: TaskState = { ...initialState(input), phase: "interrupted", scope: await scopeOf(input) }
  const recovery = { state, content: [], release() {} }
  for (const changes of [{ account: "x" }, { keyId: "x" }, { projectId: "x" }, { model: "x" },
    { protocol: "chat" as const }, { parentId: "x" }, { threadId: "x" }]) {
    expect(() => restoreState({ ...state, ...changes }, recovery)).toThrow(scopeError)
  }
  expect(keyMatches(state, { ...session, keyId: "changed" })).toBe(false)
  await expect(claimRecovery({ ...state, keyId: "changed" }, session)).rejects.toThrow(scopeError)
  const different = { ...input, messages: [], recovery: { ...recovery, state: { ...state, parentId: "" } } }
  const bodies = mockTurns("responses", turn("responses", "不应发送"))
  expect((await collectTask(different)).error).toMatchObject({ message: scopeError })
  expect(bodies).toHaveLength(0)
  vi.stubGlobal("navigator", { locks: { request: (_name: string, _: object, callback: (lock: object) => unknown) => callback({}) } })
  await expect(claimRecovery(state, session)).rejects.toThrow(busyError)
  const repo = JSON.parse(await read())
  repo.headId = state.messageId
  repo.messages.push({ parentId: state.parentId, message: { id: state.messageId, content: [{ type: "data", name: "task", data: state }] } })
  await set(key, JSON.stringify(repo), chatStore)
  await storage.updateCustom!(state.threadId, { projectId: "moved" })
  await expect(claimRecovery(state, session)).rejects.toThrow(scopeError)
  vi.unstubAllGlobals()
})

test("导入历史只重建可读内容，去除凭据、工具参数、审批与原存储标识，旧版记录仍可读", async () => {
  const { account, input } = await persistent()
  mockTurns("responses", [add], "task-title mask-image sk-task-fixture Bearer sensitive")
  await collectTask(input)
  const raw = await exportConversations(account)
  expect(raw).toContain("task-title mask-image")
  expect(raw).not.toMatch(/sensitive|sk-task-fixture|keyId|apiKey|Authorization|signature/)
  const backup = JSON.parse(raw)
  expect(backup.format).toBe("new-api-chat/1")
  const msg = backup.conversations[0].messages.at(-1).message
  const priorId = msg.content[0].data.id
  Object.assign(msg.content[0].data, { readOnly: false, phase: "input", question: { scope: "operation" }, account: "forged", keyId: "forged" })
  msg.content.push({ type: "tool-call", toolName: "generate_image", args: { token: "injected" }, approval: { approved: true } })
  const imported = "imported"
  expect(await importConversations(imported, JSON.stringify(backup))).toBeGreaterThan(0)
  const [thread] = (await createChatStorage(imported).list()).threads
  const local = await get<string>(prefixFor(imported) + "messages:" + thread.remoteId, chatStore)
  const task: TaskState = JSON.parse(local!).messages.at(-1).message.content[0].data
  expect(local).not.toMatch(/injected|forged|approval/)
  expect(task).toMatchObject({ readOnly: true, phase: "interrupted", calls: [{ name: "calculate" }] })
  expect(task.id).not.toBe(priorId)
  expect(task.question).toBeUndefined()
  expect(resumable(task)).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(2)
})


test("任务引用在主消息、子对话、检查点和备份中均不保留凭据，安全来源仍可查看", async () => {
  const { account, input, read } = await persistent()
  const answer = () => Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "结论 https://papers.example.test/result?api_key=mock-private&year=2026", annotations: [
    { type: "url_citation", title: "出处 " + input.session.apiKey, url: "https://papers.example.test/report?year=2026" },
    { type: "url_citation", title: "带凭据", url: "https://papers.example.test/hidden?q=" + input.session.apiKey },
    { type: "url_citation", title: "带授权参数", url: "https://papers.example.test/private?access_token=mock-private" },
    { type: "url_citation", title: "编码过的密钥", url: "https://papers.example.test/opaque?q=%73%6b%2dtask%2dfixture" },
  ] }] }] })
  const bodies = mockTurns("responses", [
    call("spawn_agent", "s", { task: "核实", web: true }),
    call("wait_agent", "w", { agent_ids: ["A1"] }),
  ], answer(), answer())
  const result = await collectTask(input)
  expect(result.state.phase).toBe("completed")
  expect(result.state.agents[0].phase).toBe("completed")
  const expected = { url: "https://papers.example.test/report?year=2026", title: "出处 [已隐藏]" }
  expect(result.state.agents[0].sources).toEqual([expected])
  expect(result.content.filter(p => p.type === "source")).toMatchObject([expected])
  for (const raw of [JSON.stringify(result.content), await read(), await exportConversations(account), bodies.at(-1)!]) {
    expect(raw).not.toMatch(/sk-task-fixture|private\?|%73%6b%2d|\/hidden\?|mock-private/i)
    expect(raw).toContain("papers.example.test/report?year=2026")
    expect(raw).toContain("api_key=[已隐藏]&year=2026")
  }
})

test("同一密钥分多段回传时子任务不泄漏尾段，工具回传与主回答同时隐藏", async () => {
  const { input, read } = await persistent()
  const stream = () => new Response(["结果 sk-task", "-fixture 文本", ""].map(delta => "data: " +
    JSON.stringify(delta ? { type: "response.output_text.delta", delta } : { type: "response.completed" }) + "\n\n").join(""),
  { headers: { "Content-Type": "text/event-stream" } })
  const bodies = mockTurns("responses", [
    call("spawn_agent", "s", { task: "核实" }),
    call("wait_agent", "w", { agent_ids: ["A1"] }),
  ], stream(), stream())
  const result = await collectTask(input)
  expect(result.state.agents[0].answer).toBe("结果 [已隐藏] 文本")
  expect(result.content.at(-1)).toMatchObject({ text: "结果 [已隐藏] 文本" })
  expect(await read()).not.toContain("-fixture")
  expect(bodies.at(-1)).not.toContain("-fixture")
})

test("仅选区和目录授权改变兼容范围，旧版不能按普通任务恢复", async () => {
  const input = await taskInput()
  const ordinary = await scopeOf(input)
  const partial = await scopeOf({ ...input, revision: { start: 0, end: 1, text: "甲" } })
  const folder = await scopeOf({ ...input, folder: { name: "示例", files: [], skipped: [] } })
  expect(new Set([ordinary, partial, folder]).size).toBe(3)
  expect(await scopeOf({ ...input, mode: "code" })).toBe(ordinary)
  for (const scope of [partial, folder]) {
    const state = { ...initialState(input), phase: "interrupted" as const, scope }
    const bodies = mockTurns("responses", "不应发送")
    const result = await collectTask({ ...input, messageId: "resume", recovery: { state, content: [], release() {} } })
    expect(result.error).toMatchObject({ message: scopeError })
    expect(bodies).toHaveLength(0)
  }
})

test("限定只采用附件后恢复，相同参数的生图复用已有图片，资料类调用仍重新执行", async () => {
  const input = await taskInput("responses", { enabledTools: ["image_generation"], imageModel: "gpt-image-1" })
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  const draw = (id: string) => call("generate_image", id, { prompt: "兰花" })
  const bodies = mockTurns("responses", [draw("draw")], Response.json({ data: [{ b64_json: png }] }),
    new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }), [draw("again")], "图片已保存")
  const prev = await collectTask(input)
  prev.state.denied.push("project")
  const next = await collectTask({ ...input, messageId: "new", recovery: { ...prev, release() {} } })
  expect(next.state.phase).toBe("completed")
  expect(next.state.calls[1].reusedFrom).toBe("draw")
  expect(next.content.filter(p => p.type === "image")).toHaveLength(1)
  expect(bodies).toHaveLength(5)
})

test("运行结果和审查补丁的续问使用单独的范围摘要", async () => {
  const input = await taskInput()
  const scope = (custom: object) => scopeOf({ ...input, messages: input.messages.map(m => ({ ...m, metadata: { custom } })) as never })
  const all = await Promise.all([scope({}), scope({ runOutput: true }), scope({ reviewDiff: true })])
  expect(new Set(all).size).toBe(3)
  expect(all[0]).toBe(await scopeOf(input))
})
