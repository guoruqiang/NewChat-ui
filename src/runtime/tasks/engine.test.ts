import { expect, test, vi } from "vitest"
import { configureSite } from "@/config/site"
import { readTask } from "@/features/export/task-record"
import { apiClient } from "@/lib/api/client"
import { maxRounds } from "@/lib/api/tools"
import { sse } from "@/test/chat"
import { add, call, collectTask, deferred, mockTurns, taskData, taskInput, turn } from "@/test/tasks"
import { testConfig } from "@/test/site"
import { interruptedContent } from "./checkpoint"
import { runTask } from "./engine"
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
    expect(state.steps[0].phase).toBe("interrupted")
  })

  test(protocol + " 答案完整就算完成，漏记的步骤不冒充已完成。文件没写成功仍算失败", async () => {
    const input = await taskInput(protocol)
    mockTurns(protocol, [start], "答案已经给出", [start, call("write_file", "save", { name: "坏名字", content: "" })], "已保存")
    const { state, error } = await collectTask(input)
    expect(error).toBeUndefined()
    expect(state).toMatchObject({ phase: "completed", steps: [{ phase: "interrupted" }] })
    expect((await collectTask(input)).state.phase).toBe("failed")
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

  test(protocol + " 缺少结束事件保留部分正文和思考，隐藏密钥", async () => {
    const input = await taskInput(protocol)
    const content = "片段 " + input.session.apiKey
    const events = protocol === "responses" ? [
      { type: "response.reasoning_text.delta", delta: "先想 " + input.session.apiKey },
      { type: "response.output_text.delta", delta: content },
    ] : [{ choices: [{ delta: { content, reasoning_content: "先想 " + input.session.apiKey } }] }]
    const requests = mockTurns(protocol, new Response(sse(events)))
    const result = await collectTask(input)
    expect(result.state.phase).toBe("interrupted")
    expect(result.state.uncertain).toEqual(["model"])
    expect(JSON.stringify(result.content)).toContain("片段")
    expect(result.state.events.filter(e => e.kind === "thought").map(e => e.text)).toEqual(["先想 [已隐藏]"])
    expect(JSON.stringify(result.content)).not.toContain("sk-task-fixture")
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

test("交给后端后不再用本页计时，长时间没有数据或切到后台都不误判为中断", async () => {
  configureSite({ ...testConfig, backend: true }, location.origin)
  const input = await taskInput()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  try {
    const head = { "x-job-state": "pending" }
    let ready = false
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method) return new Response(null, { status: 202, headers: head })
      if (ready) return new Response(JSON.stringify({ output: [{ type: "message", content: [{ text: "完成" }] }] }),
        { headers: { "x-job-state": "done", "x-job-status": "200", "x-job-type": "application/json" } })
      await new Promise(resolve => setTimeout(resolve, 25_000))
      return new Response(null, { status: 202, headers: head })
    })
    vi.stubGlobal("fetch", send)
    const pending = collectTask(input)
    await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(1))
    await vi.advanceTimersByTimeAsync(limits.idleMs * 3)
    ready = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await pending).state.phase).toBe("completed")
    expect(send.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    configureSite(testConfig, location.origin)
  }
})

test.each(["low", "ultra"])("%s 研究预设保留分工规则，自带搜索完成后再开放任务工具", async effort => {
  const input = await taskInput("responses", { builtinSearch: true, requiredTools: ["web_search"], effort })
  input.preset = "research"
  input.temporary = true
  const hosted = Response.json({ output: [
    { type: "web_search_call", id: "s", status: "completed" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "主题信息", annotations: [
      { type: "url_citation", url: "https://example.test/facts", title: "资料" },
    ] }] },
  ] })
  const write = call("write_file", "file", { name: effort + ".md", content: "# 订正报告\n事实[1]\n[1] https://example.test/facts" })
  const requests = mockTurns("responses", hosted, [start, add], [end, write], "报告完成")
  const { state, error } = await collectTask(input)
  expect(error).toBeUndefined()
  expect(state).toMatchObject({ preset: "research", phase: "completed", required: ["web_search"], requests: 4,
    artifacts: [{ name: effort + ".md" }] })
  expect(JSON.parse(requests[0])).toMatchObject({ tool_choice: { type: "web_search" }, tools: [{ type: "web_search" }] })
  expect(requests[0]).toContain(effort === "ultra" ? "可以在有利时主动分派" : "只有用户明确要求时")
  expect(requests[0]).toContain("用户明确要求分工检索")
  expect(readTask(state)[0]).toMatchObject({ data: { preset: "research", readOnly: true, required: [], enabled: [] } })
  expect(readTask({ ...state, mode: "code" })[0]).toMatchObject({ data: { preset: undefined, readOnly: true } })
  expect(requests[0]).toContain("web=true")
  expect(requests[0]).toContain("chart 代码块")
  expect(JSON.parse(requests[1]).tools.map((item: { name: string }) => item.name)).toContain("update_plan")
})

test("每轮的思考与工具调用按先后保存，分段隔开，隐藏密钥，不发给模型，备份后仍可查看", async () => {
  const input = await taskInput()
  const key = input.session.apiKey
  const think = (delta: string, summary_index = 0) =>
    ({ type: "response.reasoning_summary_text.delta", item_id: "r", output_index: 0, summary_index, delta })
  const requests = mockTurns("responses",
    new Response(sse([think("先计算，" + key.slice(0, 5)), think(key.slice(5)), think("再核对", 1),
      { type: "response.completed", response: { output: [add] } }])),
    new Response(sse([think("结果无误"), { type: "response.output_text.delta", delta: "结果 3" }, { type: "response.completed" }])))
  let shown = ""
  const { state, content } = await collectTask(input, update => { shown += JSON.stringify(update) })
  expect(state.phase).toBe("completed")
  expect(state.events.flatMap(e => e.kind === "thought" ? [e.text] : e.kind === "call" ? [e.callId] : []))
    .toEqual(["先计算，[已隐藏]\n\n再核对", "a", "结果无误"])
  expect(state.answered).toBeGreaterThanOrEqual(state.started)
  expect(shown).not.toContain(key)
  expect(requests[1]).not.toContain("再核对")
  expect(content.at(-1)).toEqual({ type: "text", text: "结果 3" })
  const saved = readTask(state)[0]
  expect(saved).toMatchObject({ data: { answered: state.answered } })
  expect(JSON.stringify(saved)).toContain("结果无误")
})

test("搜索中的标记只在生成时显示，不写进存档", async () => {
  const input = await taskInput("responses", { builtinSearch: true })
  mockTurns("responses", new Response(sse([
    { type: "response.output_item.added", output_index: 0, item: { type: "web_search_call", id: "ws", status: "in_progress" } },
    { type: "response.output_item.done", output_index: 0, item: { type: "web_search_call", id: "ws", status: "completed" } },
    { type: "response.output_text.delta", delta: "已查到" }, { type: "response.completed" }])))
  const seen: boolean[] = []
  let saved: unknown[] = []
  for await (const { content = [] } of runTask(input)) {
    const searching = content.some(p => p.type === "data" && p.name === "searching")
    seen.push(searching)
    if (searching) saved = interruptedContent(content, taskData({ content }))
  }
  expect(seen).toContain(true)
  expect(seen.at(-1)).toBe(false)
  expect(JSON.stringify(saved)).not.toContain("searching")
})

test("不启用分工时由主任务分章检索，未写报告不显示成功。关闭图表后不附提示", async () => {
  const input = await taskInput("chat")
  const base = "new-api-chat:" + (input.session.keyId ?? input.session.accountId) + ":feature:"
  localStorage.setItem(base + "agents", "off")
  localStorage.setItem(base + "widgets", "off")
  const requests = mockTurns("chat", "未交付报告", "普通工作")
  const result = await collectTask({ ...input, preset: "research" })
  expect(result.state.phase).toBe("failed")
  expect(result.error).toMatchObject({ message: "深度研究未生成 Markdown 报告。" })
  expect(requests[0]).toContain("由你逐章联网检索")
  expect(requests[0]).not.toMatch(/spawn_agent|chart 代码块/)
  expect((await collectTask(input)).state.phase).toBe("completed")
  expect(requests[1]).not.toMatch(/深度研究|分章检索|chart 代码块/)
})

const source = "https://example.test/fact"
const report = "核实结果 [1]\n[1] " + source

test.each([true, false])("研究只验最后保存的 Markdown，最终报告有正文列表引用 %s", async cited => {
  const input = await taskInput("chat", { requiredTools: ["web_search"] })
  const search = call("web_run", "web", { search_query: [{ q: "主题" }] })
  const result = Response.json({ output: "核实", results: [{ url: source }] })
  const notes = call("write_file", "notes", { name: "笔记.md", content: cited ? "笔记" : report })
  const write = call("write_file", "save", { name: "报告.md", content: cited ? "1. 气温升高 [1](" + source + ")" : "没有引用" })
  const requests = mockTurns("chat", [search], result, [start, add, end, notes, write], "已完成")
  const { state, error } = await collectTask({ ...input, threadId: "final-" + cited, temporary: true, preset: "research" })
  expect(requests).toHaveLength(4)
  expect(state.artifacts?.map(file => file.name)).toEqual(["笔记.md", "报告.md"])
  expect(state.phase).toBe(cited ? "completed" : "failed")
  if (cited) expect(error).toBeUndefined()
  else expect(error).toMatchObject({ message: "研究报告缺少与检索来源对应的编号引用。" })
})

test.each([
  ["缺少章节", report, "深度研究缺少章节计划。"],
  ["检索失败", report, "深度研究未取得可核实的检索来源。"],
  ["只有正文", "研究结果", "研究报告缺少与检索来源对应的编号引用。"],
  ["只有来源", "[1] " + source, "研究报告缺少与检索来源对应的编号引用。"],
  ["只有行内代码", "数组 `a[1]`\n[1] " + source, "研究报告缺少与检索来源对应的编号引用。"],
  ["只有列表链接", "1. [1](" + source + ")", "研究报告缺少与检索来源对应的编号引用。"],
  ["错误编号", report.replace("[1]", "[2]"), "研究报告缺少与检索来源对应的编号引用。"],
  ["假网址", report + "/other", "研究报告缺少与检索来源对应的编号引用。"],
])("研究交付缺陷 %s 即使成功写入 Markdown 也不能完成", async (reason, content, message) => {
  const input = await taskInput("chat", { requiredTools: ["web_search"] })
  const search = call("web_run", "web", { search_query: [{ q: "主题" }] })
  const result = reason === "检索失败"
    ? Response.json({ error: { message: "检索服务离线 sk-hidden" } }, { status: 503 })
    : Response.json({ output: "核实", results: [{ url: source }] })
  const write = call("write_file", "save", { name: reason + ".md", content })
  const requests = mockTurns("chat", [search], result, reason === "缺少章节" ? [write] : [start, add, end, write], "已完成")
  const { state, error } = await collectTask({ ...input, temporary: true, preset: "research" })
  expect(requests).toHaveLength(4)
  expect(state.artifacts).toHaveLength(1)
  expect(state.phase).toBe("failed")
  expect(error).toMatchObject({ message })
  if (reason === "检索失败") {
    expect(state.calls[0].output).toMatch(/HTTP 503.*检索服务离线 \[已隐藏\]/)
    expect(JSON.stringify(state)).not.toContain("sk-hidden")
  }
})

test.each(["responses", "chat"] as const)("%s 一次检索加计算不能标成两个章节已经检索", async protocol => {
  const input = await taskInput(protocol, { requiredTools: ["web_search"] })
  const search = call("web_run", "web", { search_query: [{ q: "主题" }] })
  const first = { id: "s1", title: "地理", status: "completed", resultCallId: "web" }
  const second = { id: "s2", title: "天气", status: "in_progress", resultCallId: "" }
  const plan = call("update_plan", "begin", { steps: [first, second] })
  const fake = call("update_plan", "done", { steps: [first, { ...second, status: "completed", resultCallId: "a" }] })
  const write = call("write_file", "save", { name: "双章报告.md", content: report })
  const requests = mockTurns(protocol, [search], Response.json({ output: "资料", results: [{ url: source }] }),
    [plan, add], [fake, write], "声称已完成")
  const { state } = await collectTask({ ...input, threadId: protocol, temporary: true, preset: "research" })
  expect(requests).toHaveLength(5)
  expect(state.phase).toBe("failed")
  expect(state.steps.map(s => s.phase)).toEqual(["completed", "failed"])
})

function hostedSearch(id: string, url: string, stream = false, status = "completed") {
  const output = [
    { type: "web_search_call", id, status },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "资料", annotations: [
      { type: "url_citation", url, title: "来源" },
    ] }] },
  ]
  return stream ? new Response(sse([{ type: "response.completed", response: { output } }])) : Response.json({ output })
}

test("独立搜索 404 转自带搜索后，单章核算使用实际完成的检索", async () => {
  const input = await taskInput("responses", { requiredTools: ["web_search"] })
  const search = call("web_run", "independent", { search_query: [{ q: "主题" }] })
  const write = call("write_file", "save", { name: "报告.md", content: report })
  const requests = mockTurns("responses", [search], Response.json({ error: { message: "unsupported" } }, { status: 404 }),
    hostedSearch("ws_A", source), [start, add], [end, write], "完成")
  const { state, error } = await collectTask({ ...input, temporary: true, preset: "research" })
  expect(requests).toHaveLength(6)
  expect(JSON.parse(requests[2]).tool_choice).toEqual({ type: "web_search" })
  expect(error).toBeUndefined()
  expect(state).toMatchObject({ phase: "completed", steps: [{ resultCallId: "ws_A" }] })
  expect(state.calls.filter(c => c.name === "web_run").map(c => c.phase)).toEqual(["failed", "completed"])
})

test.each([
  ["新证据", "ws_B", source + "-2", "completed", true],
  ["旧编号", "ws_A", source + "-2", "completed", false],
  ["旧来源", "ws_B", source, "completed", false],
  ["未完成", "ws_B", source + "-2", "in_progress", false],
  ["无效来源", "ws_B", source + "?token=secret", "completed", false],
] as const)("自带搜索关闭分工后按章交付，第二章%s", async (_, id, url, status, success) => {
  const input = await taskInput("responses", { builtinSearch: true, requiredTools: ["web_search"] })
  localStorage.setItem("new-api-chat:" + input.session.accountId + ":feature:agents", "off")
  const first = { id: "A", title: "第一章", status: "completed", resultCallId: "ws_A" }
  const second = { id: "B", title: "第二章", status: "in_progress", resultCallId: "" }
  const plan = call("update_plan", "p1", { steps: [first, second] })
  const done = call("update_plan", "p2", { steps: [first, { ...second, status: "completed", resultCallId: id }] })
  const write = call("write_file", "save", { name: "分章报告.md", content: report + "\n第二章[2]\n[2] " + source + "-2" })
  const requests = mockTurns("responses", hostedSearch("ws_A", source), [plan],
    hostedSearch(id, url, true, status), [done, write], "完成")
  const { state, error } = await collectTask({ ...input, temporary: true, preset: "research" })
  expect(requests[0]).not.toContain("spawn_agent")
  expect(requests[1]).toContain("ws_A")
  expect(state.calls.filter(c => c.name === "web_run" && c.phase === "completed")).toHaveLength(success ? 2 : 1)
  if (!success) {
    expect(state.phase).toBe("failed")
    expect(requests).toHaveLength(3)
    return
  }
  expect(requests).toHaveLength(5)
  expect(requests[3]).toContain("ws_B")
  expect(error).toBeUndefined()
  expect(state).toMatchObject({ phase: "completed", steps: [{ resultCallId: "ws_A" }, { resultCallId: "ws_B" }] })
})

test("无调用号的已完成自带搜索可用于单章，报告交付后附新检索的答复不再触发请求", async () => {
  const input = await taskInput("responses", { builtinSearch: true, requiredTools: ["web_search"] })
  const write = call("write_file", "save", { name: "结项.md", content: report })
  const requests = mockTurns("responses", hostedSearch("", source), [start, add], [end, write],
    hostedSearch("ws_extra", source + "-extra"))
  const { state, error } = await collectTask({ ...input, temporary: true, preset: "research" })
  expect(requests).toHaveLength(4)
  expect(error).toBeUndefined()
  expect(state.phase).toBe("completed")
  expect(requests[1]).toContain(state.steps[0].resultCallId)
})

const picture = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const draw = call("generate_image", "draw", { prompt: "两只猫" })
test.each(["chat", "responses"] as const)("%s 生图任务能只回答文字，非视觉模型不接收生成的图", async protocol => {
  const input = await taskInput(protocol, { enabledTools: ["image_generation"], imageAgent: true, viewImages: false })
  input.preset = "image"
  const text = mockTurns(protocol, "答复")
  expect((await collectTask(input)).state.phase).toBe("completed")
  expect(text).toHaveLength(1)
  expect(text[0]).toContain("不要在回答里自己写 SVG 代码")
  expect(text[0]).not.toMatch(/tool_choice|run_code|spawn_agent|write_file/)
  const bodies = mockTurns(protocol, [draw], Response.json({ data: [{ b64_json: picture }] }), "猫")
  expect((await collectTask(input)).state.phase).toBe("completed")
  expect(bodies).toHaveLength(3)
  expect(bodies[2]).not.toMatch(/base64|view_image/)
})

test("看图编号无效时交回错误，不提交图片", async () => {
  const input = await taskInput("responses", { enabledTools: ["image_generation"], viewImages: true, imageAgent: true,
    editableImages: [{ id: "img5", image: "data:image/png;base64," + picture, role: "assistant" }] })
  input.preset = "image"
  const bodies = mockTurns("responses", [call("view_image", "bad", { image_id: "img4" })], "请重新选择")
  const result = await collectTask(input)
  expect(result.state.calls[0]).toMatchObject({ phase: "failed", output: expect.stringContaining("图片编号无效") })
  expect(bodies[1]).not.toContain("base64")
})

test.each([5, 10])("生图等待 %i 分钟不受对话流空闲时间影响，十分钟超时有说明", async minutes => {
  const input = await taskInput("responses", { enabledTools: ["image_generation"], imageAgent: true })
  input.preset = "image"
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException("expired", "TimeoutError")), ms)
    return controller.signal
  })
  try {
    const start = deferred<AbortSignal>()
    const finish = deferred<Response>()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(turn("responses", [draw]))
      .mockImplementationOnce((_url, init) => {
        start.resolve(init.signal)
        init.signal.addEventListener("abort", () => finish.reject(init.signal.reason))
        return finish.promise
      }).mockResolvedValueOnce(turn("responses", "结果")))
    const pending = collectTask(input)
    const signal = await start.promise
    await vi.advanceTimersByTimeAsync(minutes * 60_000)
    expect(signal.aborted).toBe(minutes === 10)
    finish.resolve(Response.json({ data: [{ b64_json: picture }] }))
    const { state } = await pending
    expect(state.calls[0].output).toContain(minutes === 5 ? "已生成 img1" : "超过 10 分钟")
  } finally { timeout.mockRestore(); vi.useRealTimers() }
})
