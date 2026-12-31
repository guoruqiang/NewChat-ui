import { AssistantRuntimeProvider, useLocalRuntime, type ThreadMessageLike } from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { withChatErrors } from "@/app/chat-errors"
import { getModelInfo } from "@/config/models"
import { site } from "@/config/site"
import { saveChatSettings } from "@/features/assistants/settings"
import { modelCatalog } from "@/lib/model-catalog"
import { login } from "@/test/chat"
import { add, call, collectTask, mockTurns, taskInput, type Protocol } from "@/test/tasks"
import { compactHistory } from "./compact"
import { compactPlan, compactReader, contextEstimate, contextHistory, draftMessage, keepQuestions, latestCompact, type Compact } from "./context"
import { modelAdapter } from "./model-adapter"

const round = (id: string, question: string, answer: string): ThreadMessageLike[] => [
  { id: "u" + id, role: "user", content: question }, { id: "a" + id, role: "assistant", content: answer },
]
async function open(contextLimit: number, messages: ThreadMessageLike[], protocol: Protocol = "responses") {
  const session = await login()
  modelCatalog(session).save([{ ...getModelInfo(site.defaultModel), protocol, contextLimit, enabled: true, edited: true }])
  const adapter = withChatErrors(modelAdapter, () => {})
  const { result } = renderHook(() => useLocalRuntime(adapter, { initialMessages: messages }))
  render(<AssistantRuntimeProvider runtime={result.current}><div /></AssistantRuntimeProvider>)
  act(() => {
    result.current.registerModelContextProvider({ getModelContext: () => ({ config: { modelName: site.defaultModel } }) })
  })
  const { thread } = result.current
  const settled = async (type: string) => {
    await waitFor(() => expect(thread.getState().messages.at(-1)?.status).toMatchObject({ type }))
    await waitFor(() => expect(thread.getState().isRunning).toBe(false))
    return thread.getState().messages.at(-1)!
  }
  return {
    thread, session,
    async ask(text: string, custom = {}, type = "complete") {
      act(() => { thread.append({ role: "user", content: [{ type: "text", text }], runConfig: { custom } }) })
      return settled(type)
    },
    async compact(type = "complete") {
      const parentId = thread.getState().messages.at(-1)!.id
      act(() => { thread.startRun({ parentId, runConfig: { custom: { mode: "compact" } } }) })
      return settled(type)
    },
  }
}
type Item = { type?: string; role?: string; content?: unknown; encrypted_content?: string }
type Body = { input: Item[]; prompt_cache_key?: string; instructions?: string; tools?: unknown }
const read = (body: string) => JSON.parse(body) as Body
const sent = (body: string) => read(body).input
const user = (content: string) => ({ role: "user", content })
const reply = (content: string) => ({ role: "assistant", content })
const trigger = { type: "compaction_trigger" }
/** 上游返回的压缩结果，以及之后请求里对应的一项。 */
const sealed = (data: string) => Response.json({ output: [{ type: "compaction", id: "cmp_" + data, encrypted_content: data }] })
const item = (data: string) => ({ type: "compaction", id: "cmp_" + data, encrypted_content: data })
const refusal = (status: number, error: object) => Response.json({ error }, { status })
const unreadable = () => refusal(400, { code: "invalid_encrypted_content", message: "The encrypted content could not be verified." })
const note = (data: string) => ({ type: "data", name: "activity", data: expect.stringContaining(data) })
const headers = (index: number) => new Headers(vi.mocked(fetch).mock.calls[index][1]!.headers)

test("手动压缩后只发送用户原话、官方压缩结果和新问题，再次压缩沿用同一个会话编号，原消息仍保留", async () => {
  const chat = await open(1000, [...round("1", "代号是蓝鲸", "记住了"), ...round("2", "下一步", "先灌溉")])
  const bodies = mockTurns("responses", sealed("密文一"), "好的", sealed("密文二"), "完成")
  const done = await chat.compact()
  expect(sent(bodies[0])).toEqual([user("代号是蓝鲸"), reply("记住了"), user("下一步"), reply("先灌溉"), trigger])
  expect(read(bodies[0]).tools).toBeUndefined()
  expect(headers(0).get("x-codex-beta-features")).toBe("remote_compaction_v2")
  expect(headers(0).get("session-id")).toBe(read(bodies[0]).prompt_cache_key)
  const key = read(bodies[0]).prompt_cache_key!
  expect(key).toMatch(/^[\da-f-]{36}$/)
  expect(done.content).toEqual([note("已压缩")])
  expect(done.metadata.custom).toMatchObject({ mode: "compact", compact: { until: "a2", key, id: "cmp_密文一", data: "密文一", model: site.defaultModel } })
  expect(compactPlan(chat.thread.getState().messages, undefined, done.metadata.custom.compact as Compact)).toBeUndefined()
  await chat.ask("继续")
  expect(sent(bodies[1])).toEqual([user("代号是蓝鲸"), user("下一步"), item("密文一"), user("继续")])
  expect(headers(1).has("x-codex-beta-features")).toBe(false)
  expect(headers(1).get("session-id")).toBe(key)
  // 不带说明时，有的上游会换上自己的默认说明，影响压缩质量。
  expect(read(bodies[0]).instructions).toContain("完整记住")
  expect(read(bodies[1]).instructions).toBe(read(bodies[0]).instructions)
  expect(chat.thread.getState().messages.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant", "assistant", "user", "assistant"])
  await chat.compact()
  expect(sent(bodies[2])).toEqual([user("代号是蓝鲸"), user("下一步"), item("密文一"), user("继续"), reply("好的"), trigger])
  await chat.ask("收尾")
  expect(sent(bodies[3])).toEqual([user("代号是蓝鲸"), user("下一步"), user("继续"), item("密文二"), user("收尾")])
  expect(bodies.map(body => read(body).prompt_cache_key)).toEqual([key, key, key, key])
})

test("压缩请求和之后的提问都带上用户自己的提示词，不改动内容", async () => {
  const chat = await open(1000, round("1", "一", "二"))
  saveChatSettings(chat.session.accountId, { systemPrompt: "只用英文回答" })
  const bodies = mockTurns("responses", sealed("密文"), "ok")
  await chat.compact()
  await chat.ask("三")
  expect(sent(bodies[0])).toEqual([user("一"), reply("二"), trigger])
  expect(sent(bodies[1])).toEqual([user("一"), item("密文"), user("三")])
  for (const body of bodies) expect(read(body).instructions).toMatch(/^只用英文回答\n\n对话中已经确定的事实/)
})

test("没有压缩过的对话不带会话编号和说明", async () => {
  const chat = await open(1000, [])
  const bodies = mockTurns("responses", "好的")
  await chat.ask("你好")
  expect(read(bodies[0])).not.toHaveProperty("prompt_cache_key")
  expect(read(bodies[0])).not.toHaveProperty("instructions")
  expect(headers(0).has("session-id")).toBe(false)
})

test("超过上限时先压缩再回答，重新生成沿用同一份结果，用户原话超出保留上限时截断最早的一条", async () => {
  const chat = await open(100, [...round("1", "甲".repeat(97), "收到"), ...round("2", "短问", "短答")])
  const bodies = mockTurns("responses", sealed("密文"), "回答一", "回答二")
  const answer = await chat.ask("新问题")
  expect(bodies).toHaveLength(2)
  expect(sent(bodies[1])).toEqual([user("甲".repeat(23)), user("短问"), item("密文"), user("新问题")])
  expect(answer.content).toEqual([{ type: "text", text: "回答一" }, note("已压缩")])
  act(() => { chat.thread.getMessageById(answer.id).reload({ runConfig: { custom: { compact: answer.metadata.custom.compact } } }) })
  await waitFor(() => expect(chat.thread.getState().messages.at(-1)?.content[0]).toEqual({ type: "text", text: "回答二" }))
  expect(sent(bodies[2])).toEqual(sent(bodies[1]))
  // 用户在提醒后选择照样发送。压缩结果只在第一条回答里存一份。
  const kept = mockTurns("responses", "回答三")
  const long = await chat.ask("丙".repeat(120), { keepAll: true })
  expect(kept).toHaveLength(1)
  expect(sent(kept[0])).toHaveLength(6)
  expect(long.metadata.custom.compact).toBeUndefined()
})

test("自动压缩失败时照原样发送并说明原因，渠道已拒绝过长请求时停止并报错", async () => {
  const chat = await open(100, round("1", "甲".repeat(120), "收到"))
  const failure = () => refusal(503, { message: "渠道繁忙" })
  const bodies = mockTurns("responses", failure(), failure(), "照常回答", failure(), sealed("密文"), "好的", refusal(400, { message: "参数错误" }))
  const answer = await chat.ask("新问题")
  expect(sent(bodies[2])).toEqual([user("甲".repeat(120)), reply("收到"), user("新问题")])
  expect(answer.content).toEqual([{ type: "text", text: "照常回答" }, note("压缩没有成功，已按原文发送。HTTP 503 渠道繁忙")])
  // 渠道临时出错时再请求一次，其他错误不重试。
  expect((await chat.ask("再问", { compact: true })).content).toEqual([{ type: "text", text: "好的" }, note("已压缩")])
  const failed = await chat.ask("又问", { compact: true }, "incomplete")
  expect(bodies).toHaveLength(7)
  expect(failed.status).toMatchObject({ error: { message: expect.stringContaining("参数错误") } })
})

test("渠道拒绝过长请求后压缩此前全部对话", async () => {
  const chat = await open(1000, [...round("1", "一", "二"), ...round("2", "三", "四")])
  const bodies = mockTurns("responses", sealed("密文"), "好的")
  await chat.ask("五", { compact: true })
  expect(sent(bodies[0])).toEqual([user("一"), reply("二"), user("三"), reply("四"), trigger])
  expect(sent(bodies[1])).toEqual([user("一"), user("三"), item("密文"), user("五")])
})

test("上游把压缩当成普通提问时再请求一次，仍不执行就说明原因", async () => {
  const chat = await open(1000, round("1", "一", "二"))
  const text = () => new Response("data: " + JSON.stringify({ type: "response.output_text.delta", delta: "你好" }) + "\n\n", { headers: { "content-type": "text/event-stream" } })
  const bodies = mockTurns("responses", text(), sealed("密文"), "好的", "普通回答", "普通回答")
  const done = await chat.compact()
  expect(bodies).toHaveLength(2)
  expect(done.metadata.custom).toMatchObject({ compact: { key: read(bodies[1]).prompt_cache_key, data: "密文" } })
  await chat.ask("三")
  const failed = await chat.compact("incomplete")
  expect(failed.status).toMatchObject({ error: { message: expect.stringContaining("上游没有执行压缩，请稍后重试。") } })
})

test.each([
  ["密文读不了", unreadable],
  ["固定的渠道已不可用", () => refusal(503, { code: "strict_session_binding_unavailable", message: "strict_session_binding_unavailable" })],
])("%s时换回原文再发一次，此后不再使用这份结果", async (_name, failure) => {
  const chat = await open(1000, round("1", "一", "二"))
  const bodies = mockTurns("responses", sealed("密文"), failure(), "好的", "收到")
  await chat.compact()
  const answer = await chat.ask("三")
  expect(answer.content).toEqual([{ type: "text", text: "好的" }])
  expect(sent(bodies[1])).toEqual([user("一"), item("密文"), user("三")])
  expect(sent(bodies[2])).toEqual([user("一"), reply("二"), user("三")])
  expect(read(bodies[2])).not.toHaveProperty("prompt_cache_key")
  await chat.ask("四")
  expect(sent(bodies[3])).toEqual([user("一"), reply("二"), user("三"), reply("好的"), user("四")])
})

test("压缩结果只给同一模型、同一密钥、同一分支和有效期内的会话用", async () => {
  const chat = await open(1000, [...round("1", "一", "二"), ...round("2", "三", "四")])
  const { messages } = chat.thread.getState()
  const reader = compactReader(chat.session, getModelInfo(site.defaultModel))!
  const compact: Compact = { ...reader, until: "a1", at: Date.now(), key: "k", data: "密文", kept: 10 }
  expect(latestCompact(messages, reader, compact)).toBe(compact)
  expect(latestCompact(messages, undefined, compact)).toBeUndefined()
  expect(latestCompact(messages, { ...reader, model: "other" }, compact)).toBeUndefined()
  expect(latestCompact(messages, { ...reader, owner: "other" }, compact)).toBeUndefined()
  expect(latestCompact(messages.slice(0, 1), reader, compact)).toBeUndefined()
  expect(contextHistory(messages.slice(0, 1), {}, undefined, undefined, [], compact)).toEqual([user("一")])
  // 每次请求都会续期，按最近一次活动计算。
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 40 * 60_000)
  expect(latestCompact(messages, reader, { ...compact, at: 0 })).toBeDefined()
  now.mockReturnValue(Date.now() + 20 * 60_000)
  expect(latestCompact(messages, reader, compact)).toBeUndefined()
  now.mockRestore()
  // 旧版本留下的文字摘要不再使用，发送原文。
  expect(latestCompact(messages, reader, { until: "a1", text: "摘要" })).toBeUndefined()
  expect(compactPlan(messages)).toEqual({ until: "a2" })
  expect(compactPlan(messages, undefined, compact)).toEqual({ until: "a2" })
  expect(compactPlan(messages, undefined, { ...compact, until: "a2" })).toBeUndefined()
  expect(compactPlan([])).toBeUndefined()
  expect(compactReader(chat.session, { ...getModelInfo(site.defaultModel), protocol: "chat" })).toBeUndefined()
  expect(compactReader(chat.session, getModelInfo("deepseek-chat"))).toBeUndefined()
})

test("不支持官方压缩的接口不发送压缩请求，超过上限时按原文发送", async () => {
  const chat = await open(100, round("1", "甲".repeat(120), "收到"), "chat")
  const bodies = mockTurns("chat", "回答")
  await chat.ask("新问题")
  expect(JSON.parse(bodies[0]).messages).toEqual([user("甲".repeat(120)), reply("收到"), user("新问题")])
  const failed = await chat.compact("incomplete")
  expect(failed.status).toMatchObject({ error: { message: expect.stringContaining("只有使用 Responses 接口的 OpenAI 模型支持压缩。") } })
  expect(bodies).toHaveLength(1)
})

test("保留用户原话时连同图片，回答不保留，从新到旧放满为止", () => {
  const image = { type: "image_url" as const, image_url: { url: "data:image/png;base64,AA==" } }
  const messages = [user("最早"), reply("回答"), { role: "user", content: [{ type: "text" as const, text: "看图说话" }, image] }, user("最新")]
  expect(keepQuestions(messages, 10)).toEqual([user("最早"), messages[2], messages[3]])
  expect(keepQuestions(messages, 4)).toEqual([{ role: "user", content: [{ type: "text", text: "看图" }, image] }, user("最新")])
  expect(keepQuestions(messages, 0)).toEqual([])
})

test("略微超过上限时整份压缩，超出很多或上游说太长时分段，后一段带上前一段的结果", async () => {
  const session = await login()
  modelCatalog(session).save([{ ...getModelInfo(site.defaultModel), protocol: "responses", enabled: true }])
  const target = { model: site.defaultModel, signal: new AbortController().signal }
  const messages = ["一一", "二二", "三三"].map(content => ({ role: "user" as const, content }))
  const whole = mockTurns("responses", sealed("整份"))
  expect(await compactHistory(target, messages, 4)).toMatchObject({ data: "整份" })
  expect(sent(whole[0])).toEqual([...messages, trigger])
  const parts = mockTurns("responses", sealed("前一条"), sealed("前两条"), sealed("三条都在"))
  const result = await compactHistory(target, messages, 2)
  expect(parts.map(sent)).toEqual([[messages[0], trigger], [item("前一条"), messages[1], trigger], [item("前两条"), messages[2], trigger]])
  expect(result).toEqual({ key: read(parts[0]).prompt_cache_key, id: "cmp_三条都在", data: "三条都在" })
  expect(new Set(parts.map(body => read(body).prompt_cache_key)).size).toBe(1)
  const tooLong = () => refusal(400, { code: "context_length_exceeded", message: "太长" })
  const split = mockTurns("responses", tooLong(), sealed("前一条"), sealed("都在"))
  expect(await compactHistory(target, messages, 100)).toMatchObject({ data: "都在" })
  expect(split.map(sent).slice(1)).toEqual([[messages[0], trigger], [item("前一条"), messages[1], messages[2], trigger]])
  const refused = mockTurns("responses", tooLong(), tooLong())
  await expect(compactHistory(target, messages, 100)).rejects.toMatchObject({ kind: "context" })
  expect(refused).toHaveLength(2)
})

test("工作任务的工具结果过多时压缩较早的步骤，保留设置和用户的提问", async () => {
  const input = await taskInput("responses", { model: site.defaultModel, messages: [{ role: "system", content: "用中文" },
    { role: "user", content: "先前的问题" }, { role: "assistant", content: "先前的回答" }, { role: "user", content: "请核实" }] })
  input.contextLimit = 3000
  const count = call("count_text", "long", { text: "乙".repeat(4000) })
  const reasoning = { type: "reasoning", id: "rs", encrypted_content: "思考密文" }
  const bodies = mockTurns("responses", Response.json({ output: [reasoning, count] }), sealed("密文"), [add], unreadable(), "结果 3")
  const { state, error } = await collectTask(input)
  expect(error).toBeUndefined()
  expect(state.phase).toBe("completed")
  expect(sent(bodies[1]).at(-1)).toEqual(trigger)
  expect(bodies[1]).toContain("乙乙")
  expect(bodies[1]).not.toContain("思考密文")
  const next = sent(bodies[2])
  expect(next).toEqual([user("先前的问题"), user("请核实"), item("密文"),
    { role: "user", content: expect.stringContaining('"call_id":"long"') }])
  // 任务说明和用户的设置在前，压缩用的说明在后。
  for (const index of [1, 2]) expect(read(bodies[index]).instructions).toMatch(/^处理用户委派的工作[^]*用中文\n\n对话中已经确定的事实/)
  expect(read(bodies[2]).prompt_cache_key).toBe(read(bodies[1]).prompt_cache_key)
  // 中途读不了时换回原来的步骤继续，不丢失也不重复。
  const restored = sent(bodies[4])
  expect(restored.slice(0, 3)).toEqual([user("先前的问题"), reply("先前的回答"), user("请核实")])
  expect(bodies[4].match(/"call_id":"long"/g)).toHaveLength(2)
  expect(restored.filter(value => value.type === "compaction")).toEqual([])
  expect(state.calls.map(c => c.phase)).toEqual(["completed", "completed"])
  expect(state.events.some(e => e.text === "历史较长，已压缩较早的步骤。")).toBe(true)
})

test("工作任务压缩失败时按原文继续，不反复尝试", async () => {
  const input = await taskInput("responses", { model: site.defaultModel })
  input.contextLimit = 3000
  const count = call("count_text", "long", { text: "乙".repeat(4000) })
  const bodies = mockTurns("responses", [count], refusal(400, { message: "参数错误" }), [add], "结果 3")
  const { state } = await collectTask(input)
  expect(state.phase).toBe("completed")
  expect(bodies).toHaveLength(4)
  expect(bodies[3]).toContain("乙乙")
})

test("停止压缩后对话不变，再次提问仍发送原文", async () => {
  const chat = await open(1000, round("1", "一", "二"))
  vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("", "AbortError")))
  })))
  act(() => { chat.thread.startRun({ parentId: "a1", runConfig: { custom: { mode: "compact" } } }) })
  await waitFor(() => expect(fetch).toHaveBeenCalled())
  act(() => { chat.thread.cancelRun() })
  await waitFor(() => expect(chat.thread.getState().messages.at(-1)?.status).toMatchObject({ reason: "cancelled" }))
  const bodies = mockTurns("responses", "好的")
  await chat.ask("三")
  expect(sent(bodies[0])).toEqual([user("一"), reply("二"), user("三")])
})

test("上下文条数只限制压缩之后的原文，本来就不发送的旧消息不算能省下的字数", async () => {
  const chat = await open(100, [...round("1", "甲".repeat(300), "收到"), ...round("2", "短问", "短答")])
  saveChatSettings(chat.session.accountId, { contextCount: 1 })
  const bodies = mockTurns("responses", "好的", sealed("密文"), "继续")
  await chat.ask("乙".repeat(150))
  expect(sent(bodies[0])).toEqual([user("乙".repeat(150))])
  await chat.compact()
  await chat.ask("新问题")
  expect(sent(bodies[2])).toEqual([user("乙".repeat(25)), item("密文"), user("新问题")])
  const { messages } = chat.thread.getState()
  const reader = compactReader(chat.session, getModelInfo(site.defaultModel))
  expect(contextEstimate(messages, 100, { contextCount: 1 }, undefined, undefined, [], { reader })).toMatchObject({ plan: undefined })
  const question = [...messages.slice(0, 4), draftMessage({ text: "乙".repeat(150), attachments: [], runConfig: {}, quote: undefined })]
  expect(contextEstimate(question, 100, { contextCount: 1 }, undefined, undefined, [], { reader }).rest).toBeGreaterThan(150)
  expect(contextEstimate(question.slice(0, 3), 100, {}, undefined, undefined, [], { reader }).rest).toBeLessThan(100)
})
