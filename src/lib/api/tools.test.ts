import { expect, test, vi } from "vitest"
import { site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { login, sse } from "@/test/chat"
import type { ChatDelta, ChatRequest } from "@/lib/types"
import { apiClient } from "./client"
import { streamChatCompletions } from "./chat-completions"
import { streamResponses } from "./responses"
import { parseCommands, readSearch, webRun } from "./search"

function options(extra: Partial<ChatRequest> = {}): ChatRequest {
  return { model: "test-chat", messages: [{ role: "user", content: "问题" }], signal: new AbortController().signal, ...extra }
}

const commands = { search_query: [{ q: "今天的气温", domains: ["weather.example.test"], recency: 1 }] }
const web = { type: "function_call", call_id: "s", namespace: "web", name: "run", arguments: JSON.stringify(commands) }
const searchCall = { type: "function_call", call_id: "s", name: "web_run", arguments: web.arguments }
const count = { type: "function_call", call_id: "c", name: "count_text", arguments: '{"text":"你 好"}' }
const answer = { type: "message", content: [{ type: "output_text", text: "回答" }] }
const responses = (...output: object[]) => Response.json({ output })

// 用同一组函数调用分别走两种协议，核对各自真正发给模型的请求。
function turn(protocol: "responses" | "chat", ...calls: typeof count[]) {
  if (protocol === "responses") return calls.length ? responses(...calls) : responses(answer)
  if (!calls.length) return Response.json({ choices: [{ finish_reason: "stop", message: { content: "回答" } }] })
  const tool_calls = calls.map(({ call_id, name, arguments: args }) =>
    ({ id: call_id, type: "function", function: { name, arguments: args } }))
  return Response.json({ choices: [{ finish_reason: "tool_calls", message: { tool_calls } }] })
}

function finalWithCall(protocol: "responses" | "chat", call: typeof count) {
  if (protocol === "responses") return responses(answer, call)
  return Response.json({ choices: [{ finish_reason: "tool_calls", message: { content: "回答", tool_calls: [
    { id: call.call_id, type: "function", function: { name: call.name, arguments: call.arguments } },
  ] } }] })
}

async function collect(stream: AsyncIterable<ChatDelta>) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test("web_run 只公开三个命令和长度选项，两个查询和打开、查找可组合", () => {
  expect(Object.keys(webRun.parameters.properties)).toEqual(["search_query", "open", "find", "response_length"])
  const args = {
    search_query: [...commands.search_query, { q: "周末天气" }],
    open: [{ ref_id: "turn0search0", lineno: 54 }],
    find: [{ ref_id: "https://weather.example.test", pattern: "小雨" }], response_length: "short",
  }
  expect(parseCommands(args)).toEqual({ commands: args, keyword: "今天的气温、周末天气" })
})

test("无效、越权和未提供的搜索命令在请求前拦截", () => {
  for (const value of [
    null, {}, { search_query: [] }, { search_query: [{ q: " " }] }, { search_query: [{ q: "词", recency: -1 }] },
    { search_query: [{ q: "词", domains: [12] }] }, { search_query: Array(5).fill({ q: "重复" }) },
    { ...commands, weather: [] }, { ...commands, screenshot: [{}] }, { ...commands, model: "覆盖" },
    { ...commands, response_length: ["medium"] }, { open: [{ ref_id: "javascript:alert(1)" }] },
    { open: [{ ref_id: "turn0search0", lineno: -2 }] }, { find: [{ ref_id: "turn0search0" }] },
    { find: [{ ref_id: "https://x.test", pattern: 23 }] }, { find: [{ ref_id: "file:///c:/file.txt", pattern: "词" }] },
  ]) expect(() => parseCommands(value)).toThrow(/搜索参数无效/)
})

test("搜索来源按网址去重，协议不含标题时显示域名，未提供 results 时读取正文链接", async () => {
  const output = "请看[预报](https://weather.example.test/daily) 或 http://station.example.test/。"
  expect(await readSearch(Response.json({ output, encrypted_output: "不使用" }))).toEqual({
    output, sources: [
      { url: "https://weather.example.test/daily", title: "预报" },
      { url: "http://station.example.test/", title: "station.example.test" },
    ],
  })
  const search = vi.fn(async () => Response.json({ output, results: [
    null, {}, { url: "ftp://example.test" }, { url: "javascript:void(0)" }, { url: "data:image/png;base64,AA==" },
    { url: "https://user:secret@example.test" }, { url: "https://EXAMPLE.test" }, { url: "https://example.test/" },
  ] }))
  const post = vi.fn().mockResolvedValueOnce(responses(web, count)).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options(), post, search))
  expect(chunks.filter(chunk => chunk.source)).toEqual([{ source: { url: "https://example.test/", title: "example.test" } }])
  expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
  expect(post.mock.calls[1][0].input.slice(-2)).toEqual([
    { type: "function_call_output", call_id: "s", output },
    { type: "function_call_output", call_id: "c", output: "共 3 个字符，去除空白后 2 个字符" },
  ])
})

test("第八次函数调用可以执行，缺少编号或未授权时整批不执行，包括重复和超额的调用", async () => {
  const batch = Array.from({ length: 8 }, (_, n) => ({ ...web, call_id: "q" + n }))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const post = vi.fn().mockResolvedValueOnce(responses(...batch)).mockResolvedValueOnce(responses(answer))
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledTimes(8)
  search.mockClear()
  for (const [items, message] of [
    [[web, { ...count, call_id: "" }], /编号/],
    [[web, { ...count, name: "shell" }], /未启用/],
    [[web, { ...count, namespace: "other" }], /未启用/],
    [[web, { ...web, name: "shell" }], /未启用/],
    [[web, { ...count, call_id: web.call_id }], /编号/],
    [[...batch, { ...web, call_id: " " }], /编号/],
    [[...batch, { ...count, name: "shell" }], /未启用/],
    [[{ ...web, arguments: "{" }, { ...count, name: "shell" }], /未启用/],
  ] as const) {
    await expect(collect(streamResponses(options(), async () => responses(...items), search))).rejects.toThrow(message)
  }
  expect(search).not.toHaveBeenCalled()
})

test("不同工具不能跨轮冒用已执行的编号，也不会先执行同批其他调用", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(count))
    .mockResolvedValueOnce(responses(web, { ...web, call_id: count.call_id }))
  const search = vi.fn()
  await expect(collect(streamResponses(options(), post, search))).rejects.toThrow(/编号/)
  expect(post).toHaveBeenCalledTimes(2)
  expect(search).not.toHaveBeenCalled()
})

test.each(["responses", "chat"] as const)("%s 每轮只执行前八个调用，超额逐条回传，下一轮可执行被跳过的编号", async protocol => {
  const batch = Array.from({ length: 8 }, (_, n) => ({ ...searchCall, call_id: "q" + n }))
  const overflow = { ...searchCall, call_id: "extra", arguments: "{" }
  const post = vi.fn().mockResolvedValueOnce(turn(protocol, ...batch, searchCall, overflow))
    .mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const chunks = await collect(stream(options({ protocol }), post, search))
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(search).toHaveBeenCalledTimes(9)
  expect(post).toHaveBeenCalledTimes(3)
  const body = post.mock.calls[2][0]
  const expected = [...batch.map(c => [c.call_id, "结果"]), ["s", "超出上限未执行"], ["extra", "超出上限未执行"], ["s", "结果"]]
  if (protocol === "chat") {
    expect(body.messages.filter((m: { role: string }) => m.role === "tool"))
      .toEqual(expected.map(([tool_call_id, content]) => ({ role: "tool", tool_call_id, content })))
  } else {
    expect(body.input.filter((m: { type: string }) => m.type === "function_call_output"))
      .toEqual(expected.map(([call_id, output]) => ({ type: "function_call_output", call_id, output })))
  }
})

test.each(["responses", "chat"] as const)("%s 按流式索引执行和回放前八项，不执行先到的第九个生图调用", async protocol => {
  const calls = Array.from({ length: 8 }, (_, n) => ({ ...count, call_id: "c" + n }))
  calls.push({ ...count, call_id: "draw", name: "generate_image", arguments: '{"prompt":"夕阳"}' })
  const events: object[] = [8, 0, 1, 2, 3, 4, 5, 6, 7].map(index => {
    const item = calls[index]
    if (protocol === "responses") return { type: "response.output_item.done", output_index: index, item }
    const fragment = { index, id: item.call_id, type: "function", function: { name: item.name, arguments: item.arguments } }
    return { choices: [{ delta: { tool_calls: [fragment] } }] }
  })
  events.push(protocol === "responses" ? { type: "response.completed", response: { status: "completed" } }
    : { choices: [{ finish_reason: "tool_calls" }] })
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(turn(protocol))
  const images = { generate: vi.fn(), edit: vi.fn() }
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const chunks = await collect(stream(options({ protocol }), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(chunks.filter(chunk => chunk.activity)).toHaveLength(8)
  const body = post.mock.calls[1][0]
  if (protocol === "chat") {
    expect(body.messages[1].tool_calls.map((item: { id: string }) => item.id)).toEqual(calls.map(item => item.call_id))
    expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "draw", content: "超出上限未执行" })
  } else {
    expect(body.input.slice(1, 10)).toEqual(calls)
    expect(body.input.at(-1)).toEqual({ type: "function_call_output", call_id: "draw", output: "超出上限未执行" })
  }
})

test.each(["responses", "chat"] as const)("%s 无效调用索引不能改变执行顺序", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const index of [-1, 0.5, "0"]) {
    const events = protocol === "responses" ? [
      { type: "response.output_item.done", output_index: index, item: searchCall },
      { type: "response.completed", response: { status: "completed" } },
    ] : [{ choices: [{ finish_reason: "tool_calls", delta: { tool_calls: [
      { index, id: "s", type: "function", function: { name: "web_run", arguments: searchCall.arguments } },
    ] } }] }]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(turn(protocol))
    const search = vi.fn(async () => Response.json({ output: "结果" }))
    await expect(collect(stream(options({ protocol }), post, search))).rejects.toThrow(/工具调用格式/)
    expect(search).not.toHaveBeenCalled()
  }
})

test("同批搜索保留有效调用，坏 JSON 在对应编号下回传参数错误", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(web, { ...web, call_id: "q", arguments: "{" }))
    .mockResolvedValueOnce(responses(answer))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(post.mock.calls[1][0].input.slice(-2)).toEqual([
    { type: "function_call_output", call_id: "s", output: "结果" },
    { type: "function_call_output", call_id: "q", output: expect.stringMatching(/参数无效.*无法解析/) },
  ])
})

test.each(["responses", "chat"] as const)("%s 参数无效时保留必用要求，允许沿用原编号纠正后再搜索", async protocol => {
  const post = vi.fn().mockResolvedValueOnce(turn(protocol, { ...searchCall, arguments: "{}" }))
    .mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const chunks = await collect(stream(options({ protocol, tool: "web_search" }), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  const retry = post.mock.calls[1][0]
  expect(retry.tool_choice).toEqual(protocol === "chat" ? { type: "function", function: { name: "web_run" } } : "required")
  const last = post.mock.calls[2][0]
  expect(last).not.toHaveProperty("tool_choice")
  const error = expect.stringContaining("搜索参数无效")
  if (protocol === "chat") {
    expect(last.messages[2]).toEqual({ role: "tool", tool_call_id: "s", content: error })
    expect(last.messages[4]).toEqual({ role: "tool", tool_call_id: "s", content: "结果" })
  } else {
    expect(last.input[2]).toEqual({ type: "function_call_output", call_id: "s", output: error })
    expect(last.input[4]).toEqual({ type: "function_call_output", call_id: "s", output: "结果" })
  }
})

test("连续两次搜索参数无效才停止，旧名称与 web_run 共用失败计数", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses({ ...web, arguments: "{" }))
    .mockResolvedValueOnce(responses(count, { ...searchCall, call_id: "s2", arguments: "{}" }))
  const search = vi.fn()
  await expect(collect(streamResponses(options(), post, search))).rejects.toThrow(/连续两次.*搜索参数无效/)
  expect(post).toHaveBeenCalledTimes(2)
  expect(search).not.toHaveBeenCalled()
})

test("本机工具分开累计参数错误，有效调用清零，重复已执行的编号不重置失败次数", async () => {
  const bad = { ...count, arguments: "null" }
  const divide = { ...count, name: "calculate", arguments: '{"a":3,"b":0,"operation":"divide"}', call_id: "d" }
  const post = vi.fn().mockResolvedValueOnce(responses(bad, divide, count))
    .mockResolvedValueOnce(responses({ ...bad, call_id: "bad2" }, count))
    .mockResolvedValueOnce(responses({ ...bad, call_id: "bad3" }))
  await expect(collect(streamResponses(options(), post))).rejects.toThrow(/连续两次.*参数无效/)
  expect(post).toHaveBeenCalledTimes(3)
  const replay = post.mock.calls[2][0].input.filter((item: { type: string }) => item.type === "function_call_output")
  expect(replay.map((item: { output: string }) => item.output)).toEqual([
    expect.stringContaining("参数无效"), expect.stringContaining("参数无效"), "共 3 个字符，去除空白后 2 个字符",
    expect.stringContaining("参数无效"), "共 3 个字符，去除空白后 2 个字符",
  ])
})

test.each(["responses", "chat"] as const)("%s 本机函数拒绝多余字段，错误结果不回显参数，纠正后才执行", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const call of [count, { ...count, name: "calculate", arguments: '{"a":1,"b":2,"operation":"add"}' }]) {
    const invalid = { ...call, arguments: JSON.stringify({ ...JSON.parse(call.arguments), extra: "不应回显" }) }
    const post = vi.fn().mockResolvedValueOnce(turn(protocol, invalid))
      .mockResolvedValueOnce(turn(protocol, call)).mockResolvedValueOnce(turn(protocol))
    const chunks = await collect(stream(options({ protocol, tool: "local" }), post, vi.fn()))
    const last = post.mock.calls[2][0]
    const error = protocol === "chat" ? last.messages[2].content : last.input[2].output
    expect(error).toContain("参数无效")
    expect(error).not.toMatch(/extra|不应回显/)
    expect(post.mock.calls[1][0].tool_choice).toBe("required")
    expect(last).not.toHaveProperty("tool_choice")
    const activity = call.name === "calculate" ? "计算器 · 3" : "字数统计 · 共 3 个字符，去除空白后 2 个字符"
    expect(chunks).toEqual([{ activity }, { text: "回答" }])
  }
})

test.each(["responses", "chat"] as const)("%s 同批及跨轮重复编号复用首次结果，新提问独立执行", async protocol => {
  const input = options({ protocol })
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const search = vi.fn(async () => Response.json({ output: "首次结果" }))
  const repeat = { ...searchCall, arguments: "{" }
  const post = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall, searchCall))
    .mockResolvedValueOnce(turn(protocol, repeat)).mockResolvedValueOnce(turn(protocol))
  const chunks = await collect(stream(input, post, search))
  expect(chunks.filter(chunk => chunk.searching)).toEqual([{ searching: "今天的气温" }])
  expect(search).toHaveBeenCalledOnce()
  const body = post.mock.calls[2][0]
  if (protocol === "chat") {
    expect(body.messages.filter((m: { role: string }) => m.role === "tool"))
      .toEqual(Array(3).fill({ role: "tool", tool_call_id: "s", content: "首次结果" }))
  } else {
    expect(body.input.filter((m: { type: string }) => m.type === "function_call_output"))
      .toEqual(Array(3).fill({ type: "function_call_output", call_id: "s", output: "首次结果" }))
  }
  const next = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
  await collect(stream(input, next, search))
  expect(search).toHaveBeenCalledTimes(2)
})

test("搜索总开关关闭后，即使模型强行发起调用也不会访问搜索接口", async () => {
  const search = vi.fn()
  for (const call of [web, { ...web, namespace: undefined, name: "web.run" }, { ...web, namespace: undefined, name: "web_run" }]) {
    const post = vi.fn(async () => responses(call))
    await expect(collect(streamResponses(options({ enabledTools: ["calculate"] }), post, search))).rejects.toThrow(/未启用/)
    expect(post).toHaveBeenCalledOnce()
  }
  expect(search).not.toHaveBeenCalled()
})

test("搜索沿用本次会话和当前模型，密钥仅进入配置地址的授权头，忽略搜索密文", async () => {
  await login()
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(responses(web))
    .mockResolvedValueOnce(Response.json({ output: "正文", encrypted_output: "隐藏内容" }))
    .mockResolvedValueOnce(responses(answer))
  vi.stubGlobal("fetch", fetchMock)
  const input = options({ searchId: "对话一", model: "chosen-model" })
  await collect(apiClient.streamChat(input))
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/v1/responses", "/v1/alpha/search", "/v1/responses"].map(path => site.apiBase + path))
  const [, init] = fetchMock.mock.calls[1]
  expect(init).toMatchObject({ method: "POST", signal: input.signal, credentials: "omit", redirect: "error" })
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-test")
  expect(new Headers(init?.headers).get("content-type")).toBe("application/json")
  expect(JSON.parse(String(init?.body))).toEqual({
    id: "对话一", model: "chosen-model", commands, settings: { external_web_access: true },
  })
  for (const [, request] of fetchMock.mock.calls) expect(String(request?.body)).not.toMatch(/隐藏内容|sk-test/)
})

test("搜索取消或切换登录账户后不使用新账户的凭据续答", async () => {
  for (const cancel of [true, false]) {
    await login()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(responses(web))
    vi.stubGlobal("fetch", fetchMock)
    const controller = new AbortController()
    const stream = apiClient.streamChat(options({ signal: controller.signal }))
    expect((await stream.next()).value).toEqual({ searching: "今天的气温" })
    if (cancel) controller.abort()
    else await login("sk-new")
    expect((await stream.next()).done).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(authStore.getSession()?.apiKey).toBe(cancel ? "sk-test" : "sk-new")
  }
})

test.each(["responses", "chat"] as const)("%s 停止后不再执行同批下一项或发起续答", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const batch of [[count, searchCall], [count]]) {
    const controller = new AbortController()
    const post = vi.fn().mockResolvedValueOnce(turn(protocol, ...batch))
    const search = vi.fn()
    const reader = stream(options({ protocol, signal: controller.signal }), post, search)
    expect((await reader.next()).value).toEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    controller.abort()
    await expect(reader.next()).rejects.toMatchObject({ name: "AbortError" })
    expect(search).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledOnce()
  }
})

test.each(["responses", "chat"] as const)("%s 搜索已完成时停止，不再执行同批的其他搜索或续答", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const controller = new AbortController()
  const post = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall, { ...searchCall, call_id: "s2" }))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const reader = stream(options({ protocol, signal: controller.signal }), post, search)
  expect((await reader.next()).value).toEqual({ searching: "今天的气温" })
  expect((await reader.next()).value).toEqual({ searching: "" })
  controller.abort()
  await expect(reader.next()).rejects.toMatchObject({ name: "AbortError" })
  expect(search).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledOnce()
})

test.each(["responses", "chat"] as const)("%s 前三轮带工具，第四轮只回放已有调用和结果并正常作答", async protocol => {
  const post = vi.fn()
  const calls = ["s1", "s2", "s3"].map(call_id => ({ ...searchCall, call_id }))
  for (const call of calls) post.mockResolvedValueOnce(turn(protocol, call))
  post.mockResolvedValueOnce(turn(protocol))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const chunks = await collect(stream(options({ protocol, tool: "web_search" }), post, search))
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(4)
  expect(search).toHaveBeenCalledTimes(3)
  for (const [body] of post.mock.calls.slice(0, 3)) {
    expect(body.tools).toContainEqual(protocol === "chat"
      ? expect.objectContaining({ function: expect.objectContaining({ name: "web_run" }) })
      : expect.objectContaining({ name: "web_run" }))
    if (protocol === "responses") expect(body.include).toEqual(["reasoning.encrypted_content"])
  }
  const last = post.mock.calls[3][0]
  for (const key of ["tools", "tool_choice", "include"]) expect(last).not.toHaveProperty(key)
  if (protocol === "chat") {
    expect(last.messages.slice(1)).toMatchObject(calls.flatMap(call => [
      { role: "assistant", tool_calls: [{ id: call.call_id, function: { name: "web_run", arguments: call.arguments } }] },
      { role: "tool", tool_call_id: call.call_id, content: "结果" },
    ]))
  } else {
    expect(last.input.slice(1)).toEqual(calls.flatMap(call => [
      call, { type: "function_call_output", call_id: call.call_id, output: "结果" },
    ]))
  }
})

test.each(["responses", "chat"] as const)("%s 第四轮意外出现函数时保留正文，不执行函数或发起第五轮", async protocol => {
  const post = vi.fn()
  for (const call_id of ["c1", "c2", "c3"]) post.mockResolvedValueOnce(turn(protocol, { ...count, call_id }))
  post.mockResolvedValueOnce(finalWithCall(protocol, searchCall))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const search = vi.fn()
  const chunks = await collect(stream(options({ protocol }), post, search))
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(4)
  expect(search).not.toHaveBeenCalled()
})

test.each(["responses", "chat"] as const)("%s 第四轮夹带未知或已关闭的函数仍拒绝，保留收到的正文", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const name of ["shell", "web_run"]) {
    const post = vi.fn()
    for (const call_id of ["c1", "c2", "c3"]) post.mockResolvedValueOnce(turn(protocol, { ...count, call_id }))
    post.mockResolvedValueOnce(finalWithCall(protocol, { ...searchCall, name }))
    const chunks: ChatDelta[] = []
    const search = vi.fn()
    await expect(async () => {
      for await (const chunk of stream(options({ protocol, enabledTools: ["count_text"] }), post, search)) chunks.push(chunk)
    }).rejects.toThrow(/未启用的工具/)
    expect(chunks.at(-1)).toEqual({ text: "回答" })
    expect(post).toHaveBeenCalledTimes(4)
    expect(search).not.toHaveBeenCalled()
  }
})

test("兼容接口每次提问最多四轮，重复的搜索只执行一次，末轮只返回工具调用时停止", async () => {
  const post = vi.fn(async () => Response.json({ choices: [{ finish_reason: "tool_calls", message: {
    tool_calls: [{ id: "s", type: "function", function: { name: "web_run", arguments: web.arguments } }],
  } }] }))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  await expect(collect(streamChatCompletions(options({ protocol: "chat" }), post, search))).rejects.toThrow(/未启用的工具/)
  expect(post).toHaveBeenCalledTimes(4)
  expect(search).toHaveBeenCalledOnce()
})

test("兼容接口按编号拼接交错的调用，保留本轮思考，搜索异常显示并回传状态码和服务端说明后继续回答", async () => {
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([
    { choices: [{ delta: { reasoning_content: "核对", tool_calls: [
      { index: 0, id: "s", type: "function", function: { name: "web_", arguments: web.arguments.slice(0, 3) } },
      { index: 1, id: "c", type: "function", function: { name: count.name, arguments: "" } },
    ] } }] },
    { choices: [{ delta: { tool_calls: [
      { index: 1, function: { arguments: count.arguments } },
      { index: 0, function: { name: "run", arguments: web.arguments.slice(3) } },
    ] }, finish_reason: "tool_calls" }] },
  ]))).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "继续回答" } }] }))
  const search = vi.fn(async () => Response.json({ error: { message: "upstream overloaded sk-leak-123 (request id: abc)" } }, { status: 500 }))
  const result = await collect(streamChatCompletions(options({ protocol: "chat" }), post, search))
  expect(result).toContainEqual({ searching: "", activity: "联网搜索不可用：HTTP 500 upstream overloaded [已隐藏]" })
  expect(result.at(-1)).toEqual({ text: "继续回答" })
  const body = post.mock.calls[1][0]
  expect(body.messages.slice(-3)).toMatchObject([
    { role: "assistant", reasoning_content: "核对", tool_calls: [
      { id: "s", function: { name: "web_run", arguments: web.arguments } }, { id: "c", function: { name: count.name, arguments: count.arguments } },
    ] },
    { role: "tool", tool_call_id: "s", content: expect.stringContaining("HTTP 500 upstream overloaded") },
    { role: "tool", tool_call_id: "c", content: expect.stringContaining("共 3 个字符") },
  ])
  // 密钥和请求编号不显示，也不回传给模型。
  expect(JSON.stringify(body)).not.toMatch(/sk-leak|request id/)
})

test("兼容接口在调用流被截断时不执行任何函数", async () => {
  const post = vi.fn(async () => new Response(sse([{ choices: [{ delta: {
    tool_calls: [{ index: 0, id: "s", type: "function", function: { name: "web_run", arguments: web.arguments } }],
  } }] }])))
  const search = vi.fn()
  await expect(collect(streamChatCompletions(options({ protocol: "chat" }), post, search))).rejects.toThrow(/未完整返回/)
  expect(search).not.toHaveBeenCalled()
})

test("Responses 终态只含部分字段时合并之前的调用编号、命名空间及增量参数", async () => {
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([
    { type: "response.output_item.added", output_index: 0, item: { ...web, status: "in_progress", id: "fc", arguments: "" } },
    { type: "response.function_call_arguments.delta", output_index: 0, item_id: "fc", delta: web.arguments },
    { type: "response.output_item.done", item: { type: "function_call", id: "fc", status: "completed" } },
    { type: "response.completed", response: { output: [{ type: "function_call", id: "fc", arguments: "" }] } },
  ]))).mockResolvedValueOnce(responses(answer))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(post.mock.calls[1][0].input[1]).toEqual({
    type: "function_call", name: "web_run", call_id: web.call_id, arguments: web.arguments, status: "completed",
  })
})

test("拒绝未完成的 Responses 及未完成的函数调用，避免误触发搜索", async () => {
  const search = vi.fn()
  for (const status of ["failed", "cancelled", "in_progress", "incomplete"]) {
    const post = async () => Response.json({ status, output: [web] })
    await expect(collect(streamResponses(options(), post, search))).rejects.toThrow(/未完成/)
    await expect(collect(streamResponses(options(), async () => responses({ ...web, status }), search)))
      .rejects.toThrow(/未完整返回/)
  }
  expect(search).not.toHaveBeenCalled()
})

test("兼容接口拒绝编号冲突或声明有调用但实际为空的响应", async () => {
  const search = vi.fn()
  for (const deltas of [
    [{ content: "前文" }],
    [{ tool_calls: [{ index: 0, id: "one", function: { name: "web_run" } }] },
      { tool_calls: [{ index: 0, id: "two", function: { arguments: web.arguments } }] }],
  ]) {
    const post = async () => new Response(sse([
      ...deltas.map(delta => ({ choices: [{ delta }] })), { choices: [{ finish_reason: "tool_calls" }] },
    ]))
    await expect(collect(streamChatCompletions(options({ protocol: "chat" }), post, search))).rejects.toThrow(/工具调用/)
  }
  expect(search).not.toHaveBeenCalled()
})

test("兼容接口不会把非字符串函数名拼成已启用的工具", async () => {
  const post = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "tool_calls", message: {
    tool_calls: [{ id: "s", function: { name: ["web_run"], arguments: searchCall.arguments } }],
  } }] })).mockResolvedValueOnce(turn("chat"))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  await expect(collect(streamChatCompletions(options({ protocol: "chat" }), post, search))).rejects.toThrow(/工具调用格式/)
  expect(search).not.toHaveBeenCalled()
})

test("两个接口收到旧名称时，声明和回放统一为 web_run，保留调用参数与编号", async () => {
  const search = vi.fn(async () => Response.json({ output: "天气结果" }))
  const legacy = { name: "web.run", arguments: web.arguments }
  const post = vi.fn().mockResolvedValueOnce(responses({ ...web, namespace: undefined, ...legacy }))
    .mockResolvedValueOnce(responses(answer))
  await collect(streamResponses(options({ tool: "web_search" }), post, search))
  const chat = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{
    message: { tool_calls: [{ id: "s", type: "function", function: legacy }] }, finish_reason: "tool_calls",
  }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "回答" } }] }))
  await collect(streamChatCompletions(options({ protocol: "chat", tool: "web_search" }), chat, search))
  for (const mock of [post, chat]) {
    expect(mock).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(mock.mock.calls)).not.toMatch(/web\.run|"namespace"/)
  }
  expect(post.mock.calls[0][0].tools).toMatchObject([{ type: "function", name: "web_run" }])
  expect(post.mock.calls[1][0].input.slice(-2)).toEqual([
    { type: "function_call", name: "web_run", call_id: "s", arguments: web.arguments },
    { type: "function_call_output", call_id: "s", output: "天气结果" },
  ])
  expect(chat.mock.calls[0][0].tools).toMatchObject([{ type: "function", function: { name: "web_run" } }])
  expect(chat.mock.calls[1][0].messages.slice(-2)).toMatchObject([
    { role: "assistant", tool_calls: [{ id: "s", function: { name: "web_run", arguments: web.arguments } }] },
    { role: "tool", tool_call_id: "s", content: "天气结果" },
  ])
  expect(search).toHaveBeenCalledTimes(2)
})

// 负责人的渠道对 /v1/alpha/search 返回这段内容。
const unsupported = () => Response.json(
  { error: { code: "invalid_request", message: "channel does not support /v1/alpha/search (request id: 20261219)", type: "new_api_error" } },
  { status: 500 },
)
const hostedCall = { type: "web_search_call", id: "ws_1", status: "completed" }
const cited = { type: "message", content: [{ type: "output_text", text: "今天晴", annotations: [
  { type: "url_citation", url: "https://weather.example.test/today", title: "今日天气" },
] }] }

test.each(["搜索事件", "完成项", "来源事件", "正文引用"])("指定联网的本轮收到%s，仍拒绝未声明的生图函数", async evidence => {
  const draw = { type: "function_call", call_id: "draw", name: "generate_image", arguments: '{"prompt":"夕阳"}' }
  for (const builtinSearch of [false, true]) {
    const output = evidence === "完成项" ? [hostedCall, draw] : evidence === "正文引用" ? [cited, draw] : [draw]
    const events = evidence === "搜索事件" ? [{ type: "response.web_search_call.searching" }] :
      evidence === "来源事件" ? [{ type: "response.output_text.annotation.added", annotation: cited.content[0].annotations[0] }] : []
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([
      ...events, { type: "response.completed", response: { status: "completed", output } },
    ]))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const search = vi.fn()
    const request = options({ requiredTools: ["web_search"], builtinSearch })
    await expect(collect(streamResponses(request, post, search, images))).rejects.toThrow(/未启用的工具/)
    expect(post.mock.calls[0][0].tools).toMatchObject(builtinSearch ? [{ type: "web_search" }] : [{ name: "web_run" }])
    expect(post).toHaveBeenCalledOnce()
    expect(images.generate).not.toHaveBeenCalled()
    expect(images.edit).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
  }
})

test("搜索切换为自带工具后重复旧编号，直接复用原结果，不再请求独立接口", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(searchCall))
    .mockResolvedValueOnce(responses(hostedCall, cited))
  const search = vi.fn(async () => unsupported())
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledOnce()
  const [, second, third] = post.mock.calls
  expect(second[0].tools).toContainEqual({ type: "web_search" })
  const input = third[0].input
  expect(input[2]).toMatchObject({ type: "function_call_output", call_id: "s", output: expect.stringContaining("自带的搜索") })
  expect(input[4]).toEqual(input[2])
})

test("渠道不支持独立搜索接口时，改用对话接口自带的搜索续答并通知界面记住，不显示不可用", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(hostedCall, cited))
  const search = vi.fn(async () => unsupported())
  const onSearchMode = vi.fn()
  const result = await collect(streamResponses(options({ onSearchMode }), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(onSearchMode).toHaveBeenCalledExactlyOnceWith("builtin")
  expect(result.some(delta => delta.activity?.includes("不可用"))).toBe(false)
  expect(result).toContainEqual({ text: "今天晴" })
  expect(result).toContainEqual({ source: { url: "https://weather.example.test/today", title: "今日天气" } })
  // 第一轮声明函数工具，第二轮换成自带搜索，不再声明 web_run。
  expect(post.mock.calls[0][0].tools.map((tool: { name?: string }) => tool.name)).toContain("web_run")
  const second = post.mock.calls[1][0]
  expect(second.tools).toContainEqual({ type: "web_search" })
  expect(second.tools.some((tool: { name?: string }) => tool.name === "web_run")).toBe(false)
  expect(second.input.at(-1)).toMatchObject({ type: "function_call_output", call_id: "s", output: expect.stringContaining("自带的搜索") })
})

test("已记住使用自带搜索时不再请求独立接口，自动模式不强制，指定搜索时强制并以搜索记录确认", async () => {
  const search = vi.fn()
  const auto = vi.fn().mockResolvedValueOnce(responses(answer))
  await collect(streamResponses(options({ builtinSearch: true }), auto, search))
  expect(auto.mock.calls[0][0].tools).toContainEqual({ type: "web_search" })
  expect(auto.mock.calls[0][0]).not.toHaveProperty("tool_choice")

  const forced = vi.fn().mockResolvedValueOnce(responses(hostedCall, cited))
  const result = await collect(streamResponses(options({ builtinSearch: true, requiredTools: ["web_search"] }), forced, search))
  expect(forced.mock.calls[0][0]).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: { type: "web_search" } })
  expect(result).toContainEqual({ text: "今天晴" })

  // 指定了搜索但上游没有搜索记录，仍然报错，避免把未联网的回答当成已联网。
  const skipped = vi.fn().mockResolvedValueOnce(responses(answer))
  await expect(collect(streamResponses(options({ builtinSearch: true, requiredTools: ["web_search"] }), skipped, search)))
    .rejects.toThrow("渠道未调用搜索工具")
  expect(search).not.toHaveBeenCalled()
})

test("自带搜索以流式返回时显示进度，开始输出正文后清除", async () => {
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([
    { type: "response.output_item.added", output_index: 0, item: { type: "web_search_call", id: "ws_1", status: "in_progress" } },
    { type: "response.web_search_call.searching", output_index: 0, item_id: "ws_1" },
    { type: "response.output_item.done", output_index: 0, item: hostedCall },
    { type: "response.output_text.delta", delta: "今天晴" },
    { type: "response.completed", response: { status: "completed", output: [hostedCall, cited] } },
  ]), { headers: { "content-type": "text/event-stream" } }))
  const result = await collect(streamResponses(options({ builtinSearch: true, requiredTools: ["web_search"] }), post))
  const progress = result.filter(delta => delta.searching !== undefined).map(delta => delta.searching)
  expect(progress[0]).toBe("网页")
  expect(progress.at(-1)).toBe("")
  expect(result).toContainEqual({ text: "今天晴" })
})

test("兼容接口没有自带搜索，独立接口不支持时显示渠道返回的原因并继续回答", async () => {
  const post = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{
    message: { tool_calls: [{ id: "s", type: "function", function: { name: "web_run", arguments: web.arguments } }] },
    finish_reason: "tool_calls",
  }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "继续回答" } }] }))
  const onSearchMode = vi.fn()
  const result = await collect(streamChatCompletions(options({ protocol: "chat", onSearchMode }), post, async () => unsupported()))
  expect(onSearchMode).not.toHaveBeenCalled()
  expect(result).toContainEqual({
    searching: "", activity: "联网搜索不可用：HTTP 500 channel does not support /v1/alpha/search",
  })
  expect(result.at(-1)).toEqual({ text: "继续回答" })
})
