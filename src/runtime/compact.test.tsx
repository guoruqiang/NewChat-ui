import { AssistantRuntimeProvider, useLocalRuntime, type ThreadMessageLike } from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { withChatErrors } from "@/app/chat-errors"
import { getModelInfo } from "@/config/models"
import { site } from "@/config/site"
import { saveChatSettings } from "@/features/assistants/settings"
import { modelCatalog } from "@/lib/model-catalog"
import type { WireMessage } from "@/lib/types"
import { login } from "@/test/chat"
import { add, call, collectTask, mockTurns, taskInput, type Protocol } from "@/test/tasks"
import { summarize } from "./compact"
import { compactPlan, contextEstimate, contextHistory, draftMessage, latestCompact } from "./context"
import { modelAdapter } from "./model-adapter"

const tooLong = () => Response.json({ error: { code: "context_length_exceeded", message: "太长" } }, { status: 400 })
const round = (id: string, question: string, answer: string): ThreadMessageLike[] => [
  { id: "u" + id, role: "user", content: question }, { id: "a" + id, role: "assistant", content: answer },
]
const summary = (text: string) => ({ role: "user", content: expect.stringMatching(new RegExp("摘要[^]*" + text)) })

async function open(protocol: Protocol, contextLimit: number, messages: ThreadMessageLike[]) {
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
    await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe(type))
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
const sent = (body: string): WireMessage[] => JSON.parse(body).input ?? JSON.parse(body).messages
const note = (data: string) => ({ type: "data", name: "activity", data: expect.stringContaining(data) })

describe.each(["responses", "chat"] as const)("%s", protocol => {
  test("手动压缩后只发送摘要、最近一轮和新问题，原消息仍保留", async () => {
    const chat = await open(protocol, 1000, [...round("1", "代号是蓝鲸", "记住了"), ...round("2", "下一步", "先灌溉")])
    const bodies = mockTurns(protocol, "代号：蓝鲸", "好的", "代号：蓝鲸，已灌溉", "完成")
    const done = await chat.compact()
    expect(sent(bodies[0]).slice(0, -1)).toEqual([{ role: "user", content: "代号是蓝鲸" }, { role: "assistant", content: "记住了" }])
    expect(JSON.parse(bodies[0])).not.toHaveProperty("tools")
    expect(done.content).toEqual([note("已压缩")])
    expect(done.metadata.custom).toMatchObject({ mode: "compact", compact: { until: "a1", text: "代号：蓝鲸" } })
    await chat.ask("继续")
    expect(sent(bodies[1])).toEqual([summary("代号：蓝鲸"), { role: "user", content: "下一步" },
      { role: "assistant", content: "先灌溉" }, { role: "user", content: "继续" }])
    expect(chat.thread.getState().messages.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant", "assistant", "user", "assistant"])
    // 再次压缩以上一份摘要为起点，不重发已压缩的原文。
    await chat.compact()
    expect(sent(bodies[2]).slice(0, -1)).toEqual([summary("代号：蓝鲸"), { role: "user", content: "下一步" }, { role: "assistant", content: "先灌溉" }])
    await chat.ask("收尾")
    expect(sent(bodies[3])).toEqual([summary("已灌溉"), { role: "user", content: "继续" }, { role: "assistant", content: "好的" }, { role: "user", content: "收尾" }])
    // 上次压缩后只多了一轮，再次压缩时连这一轮一起整理。
    const more = mockTurns(protocol, "第三份", "第四份")
    await chat.compact()
    expect(sent(more[0])).toHaveLength(4)
    const last = await chat.compact()
    expect(sent(more[1]).slice(0, -1)).toEqual([summary("第三份"), { role: "user", content: "收尾" }, { role: "assistant", content: "完成" }])
    expect(last.metadata.custom).toMatchObject({ compact: { text: "第四份" } })
    expect(compactPlan(chat.thread.getState().messages, 1000)).toBeUndefined()
  })

  test("超过上限时先压缩再回答，重新生成沿用同一份摘要", async () => {
    const chat = await open(protocol, 100, [...round("1", "甲".repeat(97), "收到"), ...round("2", "短问", "短答")])
    const bodies = mockTurns(protocol, "有很多甲", "回答一", "回答二")
    const answer = await chat.ask("新问题")
    expect(bodies).toHaveLength(2)
    expect(sent(bodies[1])).toEqual([summary("有很多甲"), { role: "user", content: "短问" }, { role: "assistant", content: "短答" }, { role: "user", content: "新问题" }])
    expect(answer.content).toEqual([{ type: "text", text: "回答一" }, note("已压缩")])
    act(() => { chat.thread.getMessageById(answer.id).reload({ runConfig: { custom: { compact: answer.metadata.custom.compact } } }) })
    await waitFor(() => expect(chat.thread.getState().messages.at(-1)?.content[0]).toEqual({ type: "text", text: "回答二" }))
    expect(sent(bodies[2])).toEqual(sent(bodies[1]))
    // 用户在提醒后选择照样发送。摘要只在第一条回答里存一份。
    const kept = mockTurns(protocol, "回答三")
    const long = await chat.ask("丙".repeat(120), { keepAll: true })
    expect(sent(kept[0])).toHaveLength(6)
    expect(long.metadata.custom.compact).toBeUndefined()
  })

  test("自动压缩失败时照原样发送并说明原因，渠道已拒绝过长请求时停止并报错", async () => {
    const chat = await open(protocol, 100, round("1", "甲".repeat(120), "收到"))
    const failure = () => Response.json({ error: { message: "渠道繁忙" } }, { status: 503 })
    const bodies = mockTurns(protocol, failure(), "照常回答", failure())
    const answer = await chat.ask("新问题")
    expect(sent(bodies[1])).toEqual([{ role: "user", content: "甲".repeat(120) }, { role: "assistant", content: "收到" }, { role: "user", content: "新问题" }])
    expect(answer.content).toEqual([{ type: "text", text: "照常回答" }, note("压缩没有成功，已按原文发送。HTTP 503 渠道繁忙")])
    const failed = await chat.ask("再问", { compact: true }, "incomplete")
    expect(bodies).toHaveLength(3)
    expect(failed.status).toMatchObject({ error: { message: expect.stringContaining("渠道繁忙") } })
  })

  test("渠道拒绝过长请求后压缩此前全部对话", async () => {
    const chat = await open(protocol, 1000, [...round("1", "一", "二"), ...round("2", "三", "四")])
    const bodies = mockTurns(protocol, "全部摘要", "好的")
    await chat.ask("五", { compact: true })
    expect(sent(bodies[0])).toHaveLength(5)
    expect(sent(bodies[1])).toEqual([summary("全部摘要"), { role: "user", content: "五" }])
  })

  test("摘要请求也过长时减半分批，后一批带上前一批的摘要", async () => {
    const session = await login()
    modelCatalog(session).save([{ ...getModelInfo("test"), protocol, enabled: true }])
    const messages = ["一", "二", "三"].map(content => ({ role: "user" as const, content }))
    const bodies = mockTurns(protocol, tooLong(), "前两条", "三条都在")
    const target = { session, model: "test", protocol, signal: new AbortController().signal }
    expect(await summarize(target, messages)).toBe("三条都在")
    expect(sent(bodies[1]).slice(0, -1)).toEqual(messages.slice(0, 2))
    expect(sent(bodies[2]).slice(0, -1)).toEqual([summary("前两条"), messages[2]])
    mockTurns(protocol, tooLong())
    await expect(summarize(target, messages.slice(0, 1))).rejects.toMatchObject({ kind: "context" })
  })

  test("工作任务的工具结果过多时压缩较早的步骤，保留设置和本轮问题", async () => {
    const input = await taskInput(protocol, { messages: [{ role: "system", content: "用中文" }, { role: "user", content: "请核实" }] })
    input.contextLimit = 3000
    const count = call("count_text", "long", { text: "乙".repeat(4000) })
    const bodies = mockTurns(protocol, [count], "字数已统计", [add], "结果 3")
    const { state, error } = await collectTask(input)
    expect(error).toBeUndefined()
    expect(state.phase).toBe("completed")
    expect(bodies[1]).toContain("乙乙")
    expect(JSON.parse(bodies[1])).not.toHaveProperty("tools")
    const next = sent(bodies[2])
    expect(next.slice(1)).toEqual([{ role: "system", content: "用中文" }, { role: "user", content: "请核实" }, summary("字数已统计[^]*\"call_id\":\"long\"")])
    expect(next[0].role).toBe("system")
    expect(state.calls.map(c => c.phase)).toEqual(["completed", "completed"])
    expect(state.events.some(e => e.text === "历史较长，已压缩较早的步骤。")).toBe(true)
  })

  test("工作任务压缩失败时按原文继续，不反复尝试", async () => {
    const input = await taskInput(protocol)
    input.contextLimit = 3000
    const count = call("count_text", "long", { text: "乙".repeat(4000) })
    const bodies = mockTurns(protocol, [count], Response.json({ error: { message: "繁忙" } }, { status: 503 }), [add], "结果 3")
    const { state } = await collectTask(input)
    expect(state.phase).toBe("completed")
    expect(bodies).toHaveLength(4)
    expect(bodies[3]).toContain("乙乙")
  })
})

test("停止压缩后对话不变，再次提问仍发送原文", async () => {
  const chat = await open("responses", 1000, round("1", "一", "二"))
  vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("", "AbortError")))
  })))
  act(() => { chat.thread.startRun({ parentId: "a1", runConfig: { custom: { mode: "compact" } } }) })
  await waitFor(() => expect(fetch).toHaveBeenCalled())
  act(() => { chat.thread.cancelRun() })
  await waitFor(() => expect(chat.thread.getState().messages.at(-1)?.status).toMatchObject({ reason: "cancelled" }))
  const bodies = mockTurns("responses", "好的")
  await chat.ask("三")
  expect(sent(bodies[0])).toEqual([{ role: "user", content: "一" }, { role: "assistant", content: "二" }, { role: "user", content: "三" }])
})

test("上下文条数只限制摘要之后的原文，本来就不发送的旧消息不算能省下的字数", async () => {
  const chat = await open("responses", 100, [...round("1", "甲".repeat(300), "收到"), ...round("2", "短问", "短答")])
  saveChatSettings(chat.session.accountId, { contextCount: 1 })
  const long = mockTurns("responses", "好的", "摘要一", "继续")
  await chat.ask("乙".repeat(150))
  expect(sent(long[0])).toEqual([{ role: "user", content: "乙".repeat(150) }])
  await chat.compact()
  await chat.ask("新问题")
  expect(sent(long[2])).toEqual([summary("摘要一"), { role: "user", content: "新问题" }])
  const { messages } = chat.thread.getState()
  expect(contextEstimate(messages, 100, { contextCount: 1 })).toMatchObject({ plan: undefined })
  const question = [...messages.slice(0, 4), draftMessage({ text: "乙".repeat(150), attachments: [], runConfig: {}, quote: undefined })]
  expect(contextEstimate(question, 100, { contextCount: 1 }).rest).toBeGreaterThan(150)
  expect(contextEstimate(question.slice(0, 3), 100, {}).rest).toBeLessThan(100)
})

test("摘要只用于包含它终点的分支，最近一轮太长时一并压缩，没有新内容时不再压缩", async () => {
  const chat = await open("responses", 1000, [...round("1", "一", "二"), ...round("2", "三", "四")])
  const { messages } = chat.thread.getState()
  const compact = { until: "a1", text: "摘要" }
  expect(latestCompact(messages, compact)).toBe(compact)
  expect(latestCompact(messages.slice(0, 1), compact)).toBeUndefined()
  expect(contextHistory(messages.slice(0, 1), {}, undefined, undefined, [], compact)).toEqual([{ role: "user", content: "一" }])
  expect(compactPlan(messages, 1000)).toEqual({ until: "a1" })
  expect(compactPlan(messages, 4)).toEqual({ until: "a2" })
  expect(compactPlan(messages, 1000, undefined, compact)).toEqual({ until: "a2" })
  expect(compactPlan(messages, 1000, undefined, { until: "a2", text: "摘要" })).toBeUndefined()
  expect(compactPlan([], 1000)).toBeUndefined()
})
