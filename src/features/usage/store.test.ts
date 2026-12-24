import { get, set, del } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { png } from "@/test/office"
import { login, sse } from "@/test/chat"
import { Task } from "@/runtime/tasks/engine"
import { add, call, collectTask, mockTurns, spawn, taskInput, turn, wait } from "@/test/tasks"
import { prefixFor } from "@/lib/storage"
import { apiClient } from "@/lib/api/client"
import type { ChatRequest } from "@/lib/types"
import { requestText } from "@/runtime/model-adapter"
import { firstDay, readUsage, recordUsage } from "./store"

async function send(request: ChatRequest) {
  const values = []
  for await (const delta of apiClient.streamChat(request)) if (delta.usage) values.push(delta.usage)
  return values
}

for (const protocol of ["chat", "responses"] as const) {
  test(protocol + " 流式和非流式累计，最后一个空 choices 和重复 usage 不多计，模型与会话归属精确", async () => {
    const session = await login("sk-usage-" + protocol)
    const chat = protocol === "chat"
    const request: ChatRequest = { protocol, threadId: "t", model: "m", signal: new AbortController().signal, messages: [] }
    const usage = chat ? { prompt_tokens: 11, completion_tokens: 8 } :
      { input_tokens: 11, output_tokens: 8, output_tokens_details: { reasoning_tokens: 4 } }
    const chunks = chat ? [{ choices: [{ delta: { content: "文字" }, finish_reason: "stop" }] },
      { choices: [], usage }, { choices: [], usage }]
      : [{ type: "response.output_text.delta", delta: "文字" }, { type: "response.completed", response: { usage } }]
    const fixture = chat ? { choices: [{ message: { content: "建议" } }] } : { output_text: "建议" }
    const bodies = mockTurns(protocol, new Response(sse(chunks)), Response.json({ ...fixture, usage }), [add], "结束",
      Response.json({ error: { message: "额度不足" } }, { status: 429 }))
    const deltas = await send(request)
    expect(deltas.at(-1)).toEqual({ input: 11, output: 8, reasoning: chat ? 0 : 4 })
    expect(await requestText({ session, model: "m", chat, threadId: "t" }, "生成建议", "失败")).toBe("建议")
    await send({ ...request, model: "m2", enabledTools: ["calculate"] })
    await expect(send({ ...request, threadId: undefined })).rejects.toMatchObject({ status: 429 })
    expect(bodies).toHaveLength(5)
    expect(JSON.parse(bodies[1])).toMatchObject({ stream: false, store: false })
    const rows = await readUsage(session.accountId)
    expect(rows).toEqual([
      { day: firstDay(1), model: "m", threadId: "t", requests: 2, input: 22, output: 16, reasoning: chat ? 0 : 8 },
      { day: firstDay(1), model: "m2", threadId: "t", requests: 2, input: 0, output: 0, reasoning: 0 },
      { day: firstDay(1), model: "m", threadId: "", requests: 1, input: 0, output: 0, reasoning: 0 },
    ])
  })

  test(protocol + " 等待用户答复时已统计上一轮，停止不重复计数", async () => {
    const input = await taskInput(protocol)
    await del(prefixFor(input.session.accountId) + "usage")
    const ask = call("request_user_input", "ask", { scope: "web_search", question: "允许联网吗？" })
    const reply = await turn(protocol, [ask]).json()
    const usage = protocol === "chat" ? { prompt_tokens: 3, completion_tokens: 2 } : undefined
    mockTurns(protocol, Response.json({ ...reply, usage }))
    const task = new Task(input, () => {})
    const run = task.run()
    await vi.waitFor(() => expect(task.state.phase).toBe("input"))
    const rows = await readUsage(input.session.accountId)
    task.stop()
    await run
    expect(rows).toMatchObject([{ requests: 1, threadId: "thread", input: usage ? 3 : 0, output: usage ? 2 : 0 }])
    expect(await readUsage(input.session.accountId)).toEqual(rows)
    expect(task.state.uncertain).toEqual([])
  })

  test(protocol + " 并行子任务和主任务均计入原会话，未返回 token 只计次数", async () => {
    const input = await taskInput(protocol)
    await del(prefixFor(input.session.accountId) + "usage")
    let main = 0
    vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      if ((body.input ?? body.messages)[0].content.includes("只读子智能体")) return turn(protocol, "已核对")
      return turn(protocol, main++ ? "完成" : [spawn("甲"), spawn("乙"), wait()])
    }))
    const { state, error } = await collectTask(input)
    expect(error).toBeUndefined()
    expect(state.requests).toBe(4)
    expect(await readUsage(input.session.accountId)).toEqual([
      { day: firstDay(1), model: "test", threadId: "thread", requests: 4, input: 0, output: 0, reasoning: 0 },
    ])
  })
}

test("同一日原子累加，清理九十天前的记录，不写入凭据", async () => {
  const session = await login("sk-days-test")
  const key = prefixFor(session.accountId) + "usage"
  const row = { model: "历史", threadId: "id", requests: 1, input: 1, output: 2, reasoning: 0 }
  await set(key, [{ ...row, day: firstDay(91) }, { ...row, day: firstDay(90) }])
  await Promise.all(Array.from({ length: 6 }, () => recordUsage(session, session.apiKey, "id")))
  const data = await get(key)
  expect(data).toHaveLength(2)
  expect(data[0].day).toBe(firstDay(90))
  expect(data[1].requests).toBe(6)
  expect(JSON.stringify(data)).not.toContain(session.apiKey)
})

test("遮罩编辑按实际图像模型统计一次，失败也计请求，不估算 token", async () => {
  const session = await login("sk-mask-usage")
  const req: ChatRequest = {
    threadId: "图片对话", model: "聊天模型", imageModel: "绘图模型", signal: new AbortController().signal, messages: [],
    imageTask: { images: ["data:image/png;base64,AA=="], prompt: "替换天空", mask: new Blob(["x"], { type: "image/png" }) },
  }
  const calls = mockTurns("responses", Response.json({ data: [{ b64_json: png }] }),
    Response.json({ error: { message: "拒绝编辑" } }, { status: 422 }),
    Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 7, output_tokens: 11 } }))
  await send(req)
  expect(await readUsage(session.accountId)).toMatchObject([{ model: "绘图模型", threadId: "图片对话", requests: 1, input: 0, output: 0, reasoning: 0 }])
  await expect(send(req)).rejects.toMatchObject({ status: 422 })
  expect(calls).toHaveLength(2)
  expect(await readUsage(session.accountId)).toMatchObject([{ model: "绘图模型", requests: 2, input: 0, output: 0 }])
  expect(await send(req)).toEqual([{ input: 7, output: 11, reasoning: 0 }])
  expect(await readUsage(session.accountId)).toMatchObject([{ model: "绘图模型", requests: 3, input: 7, output: 11 }])
})

test("交错完成的图像请求分开结算，SVG 编写模型统计用量但不多记请求", async () => {
  const session = await login("sk-usage-image-parallel")
  const request: ChatRequest = { model: "chat", imageModel: "paint", imageTask: { prompt: "画" },
    threadId: "job", messages: [], signal: new AbortController().signal }
  let i = 0
  vi.stubGlobal("fetch", async () => {
    const input = ++i
    if (input === 1) await new Promise(resolve => setTimeout(resolve, 10))
    return Response.json({ data: [{ b64_json: png }], usage: { input_tokens: input },
      svg_usage: { model: "svg", output_tokens: 5 } })
  })
  await Promise.all([send(request), send(request)])
  expect(await readUsage(session.accountId)).toMatchObject([
    { model: "paint", requests: 2, input: 3 }, { model: "svg", requests: 0, output: 10 },
  ])
})
