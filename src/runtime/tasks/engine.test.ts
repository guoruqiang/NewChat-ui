import { expect, test, vi } from "vitest"
import { apiClient } from "@/lib/api/client"
import { maxRounds } from "@/lib/api/tools"
import { sse } from "@/test/chat"
import { add, call, collectTask, mockTurns, taskInput } from "@/test/tasks"
import { limits } from "./state"

const start = call("update_plan", "p1", { steps: [{ id: "A", title: "核对数字", status: "in_progress", resultCallId: "" }] })
const end = call("update_plan", "p2", { steps: [{ id: "A", title: "核对数字", status: "completed", resultCallId: "a" }] })

for (const protocol of ["chat", "responses"] as const) {
  test(protocol + " 工作按编号计划、计算、核对、汇总，重复调用仅执行一次", async () => {
    const input = await taskInput(protocol)
    const requests = mockTurns(protocol, [start], [add], [add], [end], "结果 3")
    const { state, content, error } = await collectTask(input)
    expect(error).toBeUndefined()
    expect(state).toMatchObject({
      phase: "completed", requests: 5, model: "test", protocol, effort: "high", parentId: "question",
      steps: [{ id: "A", phase: "completed", resultCallId: "a" }],
    })
    expect(state.calls).toHaveLength(3)
    expect(state.calls[1]).toMatchObject({ stepId: "A", phase: "completed", output: "3" })
    expect(content.filter(p => p.type === "tool-call" && p.result !== undefined)).toHaveLength(3)
    expect(content.at(-1)).toEqual({ type: "text", text: "结果 3" })
    expect(requests).toHaveLength(5)
    expect(requests.every(r => !JSON.parse(r).store && r.includes("update_plan"))).toBe(true)
    expect(requests[2]).toContain("call_id")
    expect(JSON.stringify(content)).not.toContain(input.session.apiKey)
  })

  test(protocol + " 普通聊天保持四轮、末轮不声明工具，首轮请求体仅兼容协议增加用量上报", async () => {
    const { request } = await taskInput(protocol, { enabledTools: [] })
    const requests = mockTurns(protocol, "你好")
    for await (const chunk of apiClient.streamChat(request)) expect(chunk.text).toBe("你好")
    const base = { model: request.model, stream: true, store: false }
    expect(requests.map(r => JSON.parse(r))).toEqual([protocol === "responses"
      ? { ...base, input: request.messages, reasoning: { effort: "high", summary: "auto" } }
      : { ...base, stream_options: { include_usage: true }, messages: request.messages, reasoning_effort: "high" }])
    request.enabledTools = ["calculate"]
    const bodies = mockTurns(protocol, [add], [add], [add], "完成")
    for await (const chunk of apiClient.streamChat(request)) expect(chunk).toBeDefined()
    expect(maxRounds).toBe(4)
    expect(bodies).toHaveLength(4)
    expect(bodies.join("")).not.toContain("update_plan")
    expect(JSON.parse(bodies[3])).not.toHaveProperty("tools")
    const tools = JSON.parse(bodies[0]).tools
    expect(tools).toHaveLength(1)
    expect((tools[0].function ?? tools[0]).name).toBe("calculate")
  })

  test(protocol + " 没有成功结果的步骤不能显示成功", async () => {
    const input = await taskInput(protocol)
    mockTurns(protocol, [start], [call("calculate", "a", { a: 1, b: 0, operation: "divide" })], [end], "无法确认")
    const { state } = await collectTask(input)
    expect(state.calls.map(c => c.phase)).toEqual(["completed", "failed", "failed"])
    expect(state.steps[0].phase).toBe("failed")
    expect(state.phase).toBe("failed")
  })

  test(protocol + " 整批预检阻止未授权工具和重复编号冲突", async () => {
    for (const blocked of [call("write_disk", "b"), call("count_text", "a", { text: "x" }), call("calculate", "a", {})]) {
      const input = await taskInput(protocol)
      const requests = mockTurns(protocol, [add, blocked])
      const { error, state } = await collectTask(input)
      expect(error).toMatchObject({ kind: "server" })
      expect(state.calls).toHaveLength(0)
      expect(requests).toHaveLength(1)
    }
  })

  test(protocol + " 缺少结束事件保留部分正文，隐藏推理与密钥", async () => {
    const input = await taskInput(protocol)
    const content = "片段 " + input.session.apiKey
    const events = protocol === "responses" ? [
      { type: "response.reasoning_text.delta", delta: "私人推理" },
      { type: "response.output_text.delta", delta: content },
    ] : [{ choices: [{ delta: { content, reasoning_content: "私人推理" } }] }]
    const requests = mockTurns(protocol, new Response(sse(events)))
    const result = await collectTask(input)
    expect(result.state.phase).toBe("interrupted")
    expect(result.state.uncertain).toEqual(["model"])
    expect(JSON.stringify(result.content)).toContain("片段")
    expect(JSON.stringify(result.content)).not.toMatch(/私人推理|sk-task-fixture/)
    expect(requests).toHaveLength(1)
  })

  test(protocol + " 接近主轮次上限只汇总，不再调用工具", async () => {
    const input = await taskInput(protocol)
    const requests = mockTurns(protocol, ...Array.from({ length: limits.mainRounds - 1 }, () => [add]), "汇总现有结果")
    expect((await collectTask(input)).state.phase).toBe("completed")
    expect(requests).toHaveLength(24)
    expect(requests.at(-1)).toContain("已接近任务上限")
    expect(JSON.parse(requests.at(-1)!)).not.toHaveProperty("tools")
  })

  test.each([
    [401, "invalid_api_key", "auth"], [429, "rate_limit", "rate"],
    [403, "insufficient_user_quota", "quota"], [400, "context_length_exceeded", "context"],
  ] as const)(protocol + " HTTP %i 按错误分类原样保留脱敏说明，不换渠道或重发", async (status, code, kind) => {
    const input = await taskInput(protocol)
    const requests = mockTurns(protocol, Response.json({ error: { code, message: "服务端说明 sk-hidden" } }, { status }))
    const { state, error } = await collectTask(input)
    expect(error).toMatchObject({ kind, status })
    expect(state.phase).toBe("failed")
    expect(state.events.at(-1)?.text).toContain("服务端说明")
    expect(JSON.stringify(state)).not.toContain("sk-hidden")
    expect(requests).toHaveLength(1)
  })
}

test("简单任务一次完成，实际输出超出预算时停止", async () => {
  const input = await taskInput()
  const requests = mockTurns("responses", "直接回答")
  const result = await collectTask(input)
  expect(result.state).toMatchObject({ phase: "completed", steps: [], calls: [] })
  expect(requests).toHaveLength(1)
  mockTurns("responses", "字".repeat(Math.ceil(limits.outputBytes / 3)))
  expect((await collectTask(input)).state.phase).toBe("failed")
})

test("无数据 120 秒中断，等待中的请求响应取消信号", async () => {
  const input = await taskInput()
  // 用量事务依赖 fake-indexeddb 自身调度，只有请求时钟需要快进。
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  try {
    let notify!: () => void
    const started = new Promise<void>(resolve => { notify = resolve })
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      notify()
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
    })))
    const pending = collectTask(input)
    await started
    await vi.advanceTimersByTimeAsync(limits.idleMs)
    const { state, error } = await pending
    expect(state.phase).toBe("interrupted")
    expect(state.uncertain).toEqual(["model"])
    expect(error).toMatchObject({ kind: "network" })
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})
