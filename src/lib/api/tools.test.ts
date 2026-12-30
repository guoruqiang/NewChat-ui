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

test.each([true, false])("切换到自带搜索时保留本问的联网要求（必用 %s）", async forced => {
  const post = vi.fn().mockResolvedValueOnce(responses(web, { ...web, call_id: "s2" }))
    .mockResolvedValueOnce(responses(searchCall)).mockResolvedValueOnce(responses(cited))
  const search = vi.fn(async () => unsupported())
  const chunks = await collect(streamResponses(options({ requiredTools: forced ? ["web_search"] : [] }), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledTimes(3)
  for (const [body] of post.mock.calls.slice(1)) {
    if (forced) expect(body).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: { type: "web_search" } })
    else {
      expect(body.tools).toContainEqual({ type: "web_search" })
      expect(body).not.toHaveProperty("tool_choice")
    }
  }
  expect(chunks.filter(delta => delta.activity)).toEqual([])
  expect(chunks).toContainEqual({ source: { url: "https://weather.example.test/today", title: "今日天气" } })
})

const annotation = cited.content[0].annotations[0]
const citationEvent = { type: "response.output_text.annotation.added", annotation }
const complete = (...output: object[]) => ({ type: "response.completed", response: { status: "completed", output } })

const refused = { success: false, message: "渠道拒绝 sk-dummy" }
const drawCall = { ...count, name: "generate_image", arguments: '{"prompt":"落日"}' }
const failedStatus = { status: "failed", message: refused.message }
const protocols = ["responses", "chat"] as const

async function expectRejectedTurn(protocol: typeof protocols[number], response: Response,
  reason: { kind: string; serverMessage: string | undefined; message?: string }, before = false) {
  const post = vi.fn().mockResolvedValueOnce(response).mockResolvedValueOnce(turn(protocol))
  const endpoint = vi.fn(async () => Response.json({ output: "结果" }))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const chunks: ChatDelta[] = []
  await expect(async () => {
    for await (const chunk of stream(options({ protocol }), post, endpoint, { generate: endpoint, edit: endpoint })) {
      chunks.push(chunk)
    }
  }).rejects.toMatchObject({ ...reason, status: 200 })
  expect(chunks).toEqual(before ? [{ text: "前文" }] : [])
  expect(endpoint).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledOnce()
}

const terminalStatuses = ["failed", "incomplete", "cancelled", "canceled"]
const quotaDetail = { code: "insufficient_user_quota", message: "free quota exceeded sk-dummy" }
const quotaReason = { kind: "quota", serverMessage: "free quota exceeded [已隐藏]" }

const drawStart = { type: "response.output_item.added", output_index: 0, item: { ...drawCall, arguments: "" } }
const drawDelta = { type: "response.function_call_arguments.delta", output_index: 0, delta: drawCall.arguments }
const drawDone = { type: "response.function_call_arguments.done", output_index: 0, arguments: drawCall.arguments }
const prefix = { type: "response.output_text.delta", delta: "前文" }

test("Responses 参数完成事件明确给出空串时回传参数错误，不复用生图增量", async () => {
  for (const terminal of [complete(), complete({ ...drawCall, arguments: "" }), complete(drawCall)]) {
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([
      drawStart, drawDelta, { ...drawDone, arguments: "" }, terminal,
    ]))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const chunks = await collect(streamResponses(options(), post, vi.fn(), images))
    expect(images.generate).not.toHaveBeenCalled()
    expect(chunks).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0].input.at(-1)).toEqual({
      type: "function_call_output", call_id: drawCall.call_id, output: expect.stringContaining("参数无效"),
    })
  }
})

test.each(terminalStatuses)("Responses 参数事件名声明 %s，保留前文和失败说明，不恢复已收到的生图参数", async phase => {
  const failed = { type: "response.function_call_arguments." + phase, output_index: 0, message: refused.message }
  for (const terminal of [complete(), complete(drawCall)]) {
    await expectRejectedTurn("responses", new Response(sse([prefix, drawStart, drawDelta, failed, terminal])),
      { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }, true)
  }
})

const callLinks = [{ output_index: 0 }, { item_id: "fc" }, { output_index: 0, item_id: "fc" }]
const fullDraw = { ...drawCall, id: "fc", call_id: "d", arguments: '{"prompt":"画画","count":4}' }
const oneDraw = '{"prompt":"画画","count":1}'
const editCall = { ...drawCall, name: "edit_image", arguments: '{"image_id":"img1","prompt":"清晨"}' }
const editable = { role: "user" as const, image: "data:image/png;base64,YQ==" }

test.each(callLinks)("Responses 同一调用 %j 的多个完成事件互相矛盾时回传参数错误，其他生图仍遵守单张上限", async link => {
  const start = { ...drawStart, item: { ...fullDraw, arguments: "" } }
  const done = (args: string) => ({ type: drawDone.type, ...link, arguments: args })
  const output = (args: string) => ({ type: "response.output_item.done", ...link, item: { ...fullDraw, arguments: args } })
  const next = { ...drawCall, call_id: "draw2" }
  const last = { ...drawCall, call_id: "draw3" }
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  for (const [first, second] of [[fullDraw.arguments, oneDraw], [oneDraw, fullDraw.arguments], ["{", oneDraw], [oneDraw, "{"]]) {
    const final = { ...fullDraw, arguments: second }
    for (const events of [
      [start, done(first), output(second), complete(final, next, last)],
      [done(first), complete(final, next, last)],
      [done(first), done(second), complete({ ...fullDraw, arguments: "" }, next, last)],
      [start, done(first), output(second), complete({ ...fullDraw, arguments: "" }, next, last)],
      [output(first), output(second), complete(final, next, last)],
    ]) {
      const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
      const generate = vi.fn(async (_body: object) => Response.json({ data: [{ b64_json: png }] }))
      await collect(streamResponses(options(), post, vi.fn(), { generate, edit: vi.fn() }))
      expect(generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: "落日" }),
        expect.any(AbortSignal), expect.objectContaining({ prompt: "落日" }))
      const input = post.mock.calls[1][0].input
      expect(input[1]).toMatchObject({ call_id: "d", arguments: "{}" })
      expect(input.slice(-3)).toMatchObject([
        { call_id: "d", output: expect.stringContaining("参数无效") },
        { call_id: "draw2", output: expect.stringContaining("已生成 img1") },
        { call_id: "draw3", output: "本次已生成一张" },
      ])
    }
  }
})

test.each([
  { call: fullDraw, changed: oneDraw },
  { call: editCall, changed: '{"image_id":"img1","prompt":"黄昏"}' },
  { call: searchCall, changed: '{"search_query":[{"q":"其他问题"}]}' },
  { call: { ...count, name: "calculate", arguments: '{"operation":"add","a":1,"b":2}' }, changed: '{"operation":"add","a":2,"b":2}' },
])("Responses 的 $call.name 输出项完成后参数被改写，只回传错误而不执行", async ({ call, changed }) => {
  const item = { ...call, id: "fc" }
  for (const [first, second] of [[call.arguments, changed], [changed, call.arguments], ["{", call.arguments]]) {
    for (const final of [{ ...item, arguments: second }, { type: item.type, id: item.id, arguments: second }]) {
      const events = [
        { type: "response.output_item.done", output_index: 0, item: { ...item, arguments: first } },
        complete(final),
      ]
      const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
      const endpoint = vi.fn()
      const request = options({ editableImages: [editable] })
      const chunks = await collect(streamResponses(request, post, endpoint, { generate: endpoint, edit: endpoint }))
      expect(endpoint).not.toHaveBeenCalled()
      expect(chunks).toEqual([{ text: "回答" }])
      expect(post.mock.calls[1][0].input.at(-1)).toMatchObject({
        call_id: call.call_id, output: expect.stringContaining("参数无效"),
      })
    }
  }
})

test("Responses 接受等价的终态 JSON、空输出占位与 added 中的半段参数", async () => {
  const item = { ...searchCall, id: "fc" }
  const same = '{"search_query": [ { "recency": 1.0, "domains": ["weather.example.test"], "q": "今天的气温" } ]}'
  const start = { ...drawStart, item: { ...item, arguments: item.arguments.slice(0, 5) } }
  const delta = { ...drawDelta, delta: item.arguments.slice(5) }
  const done = { ...drawDone, arguments: item.arguments }
  for (const value of [item.arguments, same, ""]) {
    const output = { type: "response.output_item.done", output_index: 0, item: { ...item, arguments: value } }
    for (const fragments of [[start, delta], [start, delta, done], [done, { ...done, arguments: same }]]) {
      const events = [...fragments, output, complete({ ...item, arguments: value })]
      const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
      const search = vi.fn(async () => Response.json({ output: "检索结果" }))
      await collect(streamResponses(options(), post, search))
      expect(search).toHaveBeenCalledOnce()
      expect(JSON.parse(post.mock.calls[1][0].input[1].arguments)).toEqual(commands)
    }
  }
})

test("Responses 只有调用编号的输出项仍按实际位置核对参数终态", async () => {
  const item = { ...drawCall, call_id: "d" }
  const events = [{ type: "response.output_item.done", item }, complete({ ...item, arguments: oneDraw })]
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await collect(streamResponses(options(), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
})

test.each(["done", "failed", "error"])("Responses 输出项 %s 仅带 call_id 的明确拒绝阻止同批执行", async phase => {
  const start = { ...drawStart, item: { ...fullDraw, arguments: "" } }
  const failure = { type: "response.output_item." + phase, item: { call_id: fullDraw.call_id, ...failedStatus } }
  for (const events of [[start, failure], [failure]]) {
    await expectRejectedTurn("responses", new Response(sse([...events, complete(fullDraw, searchCall)])),
      { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
  }
})

test.each(["参数完成", "输出项完成", "直接终帧"])("Responses 已完整的增量与%s冲突时不采信升高的生图张数", async phase => {
  const start = { ...drawStart, item: { ...fullDraw, arguments: "" } }
  const done = phase === "参数完成" ? [{ ...drawDone, arguments: fullDraw.arguments }] :
    phase === "输出项完成" ? [{ type: "response.output_item.done", item: fullDraw }] : []
  const events = [start, { ...drawDelta, delta: oneDraw }, ...done, complete(fullDraw)]
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await collect(streamResponses(options(), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
})

test.each(["id", "call_id", "双编号"])("Responses 中途快照里明确完成的函数按 %s 核对终态，不采用冲突的生图张数", async key => {
  const identity = key === "id" ? { id: fullDraw.id } : key === "call_id" ? { call_id: fullDraw.call_id } : fullDraw
  const value = { type: "function_call", ...identity, status: "completed", arguments: oneDraw }
  const snapshot = { type: "response.in_progress", response: { output: [value] } }
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([snapshot, complete(fullDraw)]))).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await collect(streamResponses(options(), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
})

test("Responses 核对快照时忽略半段、无关编号、消息内容和等价参数", async () => {
  const item = { ...count, id: "fc" }
  const completed = { ...item, status: "completed", arguments: '{"text":"其他内容"}' }
  for (const value of [
    { ...completed, status: "in_progress", arguments: '{"text":' },
    { ...completed, id: "other", call_id: "other" },
    { ...completed, type: "message" }, { ...completed, arguments: '{ "text": "你 好" }' },
  ]) {
    const snapshot = { type: "response.in_progress", response: { output: [value] } }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([snapshot, complete(item)]))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post))
    expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
  }
})

test("Responses 已完成的中途快照只核对实际参数，不能单独补出缺失的生图请求", async () => {
  const snapshot = { type: "response.in_progress", response: { output: [{ ...fullDraw, status: "completed" }] } }
  for (const value of ["", undefined]) {
    const events = [snapshot, complete({ ...fullDraw, arguments: value })]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    await collect(streamResponses(options(), post, vi.fn(), images))
    expect(images.generate).not.toHaveBeenCalled()
    expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
  }
})

test("Responses 没有实际参数的完成通知不抢占后续 added 中的参数开头", async () => {
  const item = { ...searchCall, id: "fc" }
  for (const note of [{ type: drawDone.type, item_id: "fc" }, { type: "response.output_item.done", item_id: "fc" }]) {
    const events = [
      note, { ...drawStart, item: { ...item, arguments: item.arguments.slice(0, 5) } },
      { ...drawDelta, delta: item.arguments.slice(5) }, complete({ ...item, arguments: "" }),
    ]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
    const search = vi.fn(async () => Response.json({ output: "结果" }))
    await collect(streamResponses(options(), post, search))
    expect(search).toHaveBeenCalledOnce()
  }
})

test("Responses 无增量时也核对 added 中已完整的 JSON，空占位和半段仍取完整终态", async () => {
  for (const [value, valid] of [[oneDraw, false], ["", true], ['{"prompt":', true], ['{"count":4, "prompt":"画画"}', true]] as const) {
    const start = { ...drawStart, item: { ...fullDraw, arguments: value } }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([start, complete(fullDraw)]))).mockResolvedValueOnce(responses(answer))
    const generate = vi.fn(async () => Response.json({ data: [] }))
    await collect(streamResponses(options(), post, vi.fn(), { generate, edit: vi.fn() }))
    expect(generate).toHaveBeenCalledTimes(valid ? 1 : 0)
    if (!valid) expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
  }
})

test("Responses 纯元数据不初始化函数参数，半段增量和等价 JSON 不妨碍补齐", async () => {
  const args = fullDraw.arguments
  for (const [initial, delta, final] of [
    [args.slice(0, 6), args.slice(6), ""],
    ["", args.slice(0, 6), args],
    ["", args, '{"count":4, "prompt":"画画"}'],
  ]) {
    const events = [
      { item_id: fullDraw.id }, { ...drawStart, item: { ...fullDraw, arguments: initial } },
      { ...drawDelta, delta }, complete({ ...fullDraw, arguments: final }),
    ]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
    const generate = vi.fn(async () => Response.json({ data: [] }))
    await collect(streamResponses(options(), post, vi.fn(), { generate, edit: vi.fn() }))
    expect(generate).toHaveBeenCalledOnce()
    expect(JSON.parse(post.mock.calls[1][0].input[1].arguments)).toEqual(JSON.parse(args))
  }
})

test("Responses 失败的函数快照不让成功元数据掩盖响应或外层事件提供的真实拒绝原文", async () => {
  const item = { ...fullDraw, status: "failed", code: "200", message: "ok" }
  const detail = { message: "拒绝调用 sk-dummy" }
  for (const [outer, inner] of [[detail, {}], [{}, detail], [detail, { code: "model_not_found" }]]) {
    const event = { type: "response.in_progress", ...outer, response: { output: [item], ...inner } }
    await expectRejectedTurn("responses", new Response(sse([event, complete(fullDraw)])),
      { kind: "code" in inner ? "model" : "server", serverMessage: "拒绝调用 [已隐藏]" })
  }
})

test("Responses 已有 added 时，仅含 call_id 的输出完成项不能被错配给下一项", async () => {
  const start = { ...drawStart, item: { ...fullDraw, arguments: "" } }
  const first = { ...drawCall, call_id: fullDraw.call_id, arguments: oneDraw }
  const events = [start, { type: "response.output_item.done", item: first }, complete(fullDraw, searchCall)]
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  const search = vi.fn(async () => Response.json({ output: "检索结果" }))
  await collect(streamResponses(options(), post, search, images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(search).toHaveBeenCalledOnce()
  expect(post.mock.calls[1][0].input.slice(-2)).toMatchObject([
    { call_id: fullDraw.call_id, output: expect.stringContaining("参数无效") },
    { call_id: searchCall.call_id, output: "检索结果" },
  ])
})

test("Responses 双编号拒绝在终帧省略可选 id 时仍按同一 call_id 拦截", async () => {
  const rejected = { id: fullDraw.id, call_id: fullDraw.call_id, ...refused }
  const snapshot = { type: "response.in_progress", response: { output: [rejected] } }
  const final = { ...drawCall, call_id: fullDraw.call_id }
  await expectRejectedTurn("responses", new Response(sse([snapshot, complete(final)])),
    { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
})

test.each(["failed", "error", "done"])("Responses 输出项 %s 同时给出双编号，终帧省略 id 仍需保留拒绝", async phase => {
  const item = { id: fullDraw.id, call_id: fullDraw.call_id, ...failedStatus }
  const failed = { type: "response.output_item." + phase, item }
  const final = { ...drawCall, status: "completed", call_id: fullDraw.call_id }
  await expectRejectedTurn("responses", new Response(sse([prefix, failed, complete(final)])),
    { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }, true)
})

test("Responses 参数完成事件双编号在终帧缺少 id 时按 call_id 核对，显式无关编号不串项", async () => {
  const done = { type: drawDone.type, item_id: fullDraw.id, call_id: fullDraw.call_id, arguments: oneDraw }
  for (const [id, valid] of [[undefined, false], [fullDraw.id, false], ["other", true]] as const) {
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([done, complete({ ...fullDraw, id })])))
      .mockResolvedValueOnce(responses(answer))
    const generate = vi.fn(async () => Response.json({ data: [] }))
    await collect(streamResponses(options(), post, vi.fn(), { generate, edit: vi.fn() }))
    expect(generate).toHaveBeenCalledTimes(valid ? 1 : 0)
    if (!valid) expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
  }
})

const snapshotIds = [{ id: "fc" }, { call_id: "d" }, { id: "fc", call_id: "d" }]
test.each(snapshotIds)("Responses 中途失败快照省略类型，按 %j 关联已知或随后出现的函数", async identity => {
  const start = { ...drawStart, item: { ...fullDraw, arguments: "" } }
  for (const failure of [{ error: { message: refused.message } }, refused, ...terminalStatuses.map(status => ({ status, message: refused.message }))]) {
    for (const before of [[], [start]]) {
      const snapshot = { type: "response.in_progress", response: { output: [{ ...identity, ...failure }] } }
      const events = [prefix, ...before, snapshot, complete(fullDraw, searchCall)]
      await expectRejectedTurn("responses", new Response(sse(events)), { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }, true)
    }
  }
})

test("Responses 快照中的其他编号、普通消息和自带搜索不影响本机函数执行", async () => {
  const item = { ...count, id: "fc", call_id: "d" }
  for (const entry of [
    { ...refused, id: "other" }, { ...refused, call_id: "other" },
    { ...refused, type: "message", id: "fc" }, { ...refused, type: "web_search_call", id: "fc" },
    { id: "fc", status: "in_progress" },
  ]) {
    const snapshot = { type: "response.in_progress", response: { output: [entry] } }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([snapshot, complete(item)]))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post))
    expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    expect(chunks.at(-1)).toEqual({ text: "回答" })
  }
})

test.each(["created", "queued", "in_progress"])("Responses 的 %s 快照中明确拒绝函数，终帧不可恢复同批调用", async phase => {
  for (const call of [fullDraw, editCall, searchCall]) {
    const item = { ...call, id: "fc" }
    const failed = [{ error: { message: refused.message } }, refused, ...terminalStatuses.map(status => ({ status, message: refused.message }))]
    for (const failure of failed) for (const identity of [item, { type: item.type, id: item.id }]) {
      const snapshot = { type: "response." + phase, response: { status: phase, output: [count, { ...identity, ...failure }] } }
      const post = vi.fn().mockResolvedValueOnce(new Response(sse([prefix, snapshot,
        complete({ ...count, call_id: "other" }, { ...item, status: "completed" }),
      ]))).mockResolvedValueOnce(responses(answer))
      const endpoint = vi.fn()
      const chunks: ChatDelta[] = []
      const request = options({ editableImages: [editable] })
      await expect(async () => {
        for await (const chunk of streamResponses(request, post, endpoint, { generate: endpoint, edit: endpoint })) chunks.push(chunk)
      }).rejects.toMatchObject({ kind: "server", status: 200, serverMessage: "渠道拒绝 [已隐藏]" })
      expect(chunks).toEqual([{ text: "前文" }])
      expect(endpoint).not.toHaveBeenCalled()
      expect(post).toHaveBeenCalledOnce()
    }
  }
})

test("Responses 中途快照中进行中的函数不提前执行，限额优先于普通拒绝", async () => {
  const snapshot = { type: "response.in_progress", response: { output: [{ ...searchCall, status: "in_progress" }] } }
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([snapshot, complete(searchCall)]))).mockResolvedValueOnce(responses(answer))
  const search = vi.fn(async () => Response.json({ output: "检索结果" }))
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledTimes(2)
  const rejected = { ...snapshot, response: { output: [{ ...fullDraw, ...refused }, { ...count, error: quotaDetail }] } }
  await expectRejectedTurn("responses", new Response(sse([rejected, complete(fullDraw)])), quotaReason)
})

test.each(callLinks)("Responses 缺少 added 时，%j 关联的明确无效参数不能被完整调用覆盖", async link => {
  const item = { ...drawCall, id: "fc" }
  for (const value of ["", "  ", "{", null, {}, [], [item.arguments]]) {
    const events = [
      { type: drawDelta.type, ...link, delta: item.arguments },
      { type: drawDone.type, ...link, arguments: value },
      complete(item),
    ]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    await collect(streamResponses(options(), post, vi.fn(), images))
    expect(images.generate).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0].input.at(-1)).toEqual({
      type: "function_call_output", call_id: item.call_id, output: expect.stringContaining("参数无效"),
    })
  }
})

test.each(callLinks)("Responses 缺少 added 时，%j 关联的合法增量或参数完成事件能补齐空占位", async link => {
  const item = { ...count, id: "fc", arguments: "" }
  const deltas = [count.arguments.slice(0, 3), count.arguments.slice(3)].map(delta => ({ type: drawDelta.type, ...link, delta }))
  const done = { type: drawDone.type, ...link, arguments: count.arguments }
  for (const fragments of [deltas, [done], [...deltas, done]]) {
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([...fragments, complete(item)]))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post))
    expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    expect(post.mock.calls[1][0].input[1].arguments).toBe(count.arguments)
  }
})

test("Responses 先用索引后用编号的参数属于同一调用，明确无效的完成事件优先于先前的增量", async () => {
  const item = { ...drawCall, id: "fc" }
  for (const [delta, done] of [[callLinks[0], callLinks[1]], [callLinks[1], callLinks[0]]]) {
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([
      { type: drawDelta.type, ...delta, delta: drawCall.arguments },
      { type: drawDone.type, ...done, arguments: "" }, complete(item),
    ]))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    await collect(streamResponses(options(), post, vi.fn(), images))
    expect(images.generate).not.toHaveBeenCalled()
    expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
  }
})

test("Responses 缺少 added 时，后续函数项仍能关联先前明确拒绝的编号或索引", async () => {
  const item = { ...drawCall, id: "fc" }
  for (const link of callLinks) {
    const failed = { type: "response.output_item.failed", ...link, message: refused.message }
    await expectRejectedTurn("responses", new Response(sse([failed, complete(item)])),
      { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
  }
})

test("Responses 省略类型的 done 项通过编号关联函数，已报告的失败不会被完成帧覆盖", async () => {
  const item = { ...drawCall, id: "fc" }
  for (const info of [{ error: quotaDetail }, { message: refused.message }]) {
    const failed = { type: "response.output_item.done", item: { id: "fc", status: "failed", ...info } }
    const reason = "error" in info ? quotaReason : { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }
    await expectRejectedTurn("responses", new Response(sse([{ ...drawStart, item }, failed, complete(item)])), reason)
  }
})

test("Responses 未提供参数或无效参数属于其他调用时，仍能执行完整函数", async () => {
  const item = { ...count, id: "fc" }
  for (const fields of [...callLinks, { item_id: "other", arguments: null }, { output_index: 1, arguments: "" }]) {
    const events = [{ type: drawDone.type, ...fields }, complete(item)]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post))
    expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    expect(post).toHaveBeenCalledTimes(2)
  }
})

const itemTerminations = [...terminalStatuses, "error"].map(phase => "response.output_item." + phase)
test.each(["response.function_call_arguments.error", ...itemTerminations])(
  "Responses %s 拒绝的函数通过调用项、编号或索引关联，后续完成帧不能恢复执行", async type => {
    const item = { ...drawCall, id: "fc" }
    const start = { ...drawStart, item }
    for (const link of [{ item }, { item_id: "fc" }, { output_index: 0 }, { item_id: "fc", output_index: 0 }]) {
      const failed = { type, ...link, message: refused.message }
      await expectRejectedTurn("responses", new Response(sse([prefix, start, failed, complete(item)])),
        { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }, true)
    }
  })

test("Responses 其他输出项的失败事件不影响正常完成的函数", async () => {
  const item = { ...count, id: "fc" }
  for (const type of itemTerminations) {
    for (const other of [{ item_id: "无关编号" }, { output_index: 1 }, { item: answer }, { item: hostedCall }]) {
      const events = [
        { ...drawStart, item: { ...item, arguments: "" } },
        { type, ...other, message: "其他输出不可用" },
        { ...drawDelta, delta: item.arguments }, { ...drawDone, arguments: item.arguments }, complete(item),
      ]
      const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(responses(answer))
      const chunks = await collect(streamResponses(options(), post))
      expect(post).toHaveBeenCalledTimes(2)
      expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
      expect(chunks.at(-1)).toEqual({ text: "回答" })
    }
  }
})

const p5Message = "Your input exceeds the context window of this model. Please adjust your input and try again."
const limits = [
  { code: "context_length_exceeded", kind: "context" },
  { code: "insufficient_user_quota", kind: "quota" },
  { code: "pre_consume_token_quota_failed", kind: "quota" },
  { code: undefined, kind: "context" },
].map(({ code, kind }) => ({
  code: code ?? "P5 原文", detail: { code, message: code ? "超出限制 sk-fake" : p5Message },
  reason: { kind, serverMessage: code ? "超出限制 [已隐藏]" : p5Message },
}))
const metadata = [{ code: "ok", message: "成功" }, { code: "info", message: "计费用量" }]

test.each([{ ...quotaDetail }, { error: quotaDetail }, { status: "failed", ...quotaDetail }])(
  "Responses 消息项明确拒绝时，优先保留脱敏说明，不执行同批函数（%j）", async info => {
    const item = { ...answer, ...info }
    await expectRejectedTurn("responses", responses(item, drawCall), quotaReason)
    await expectRejectedTurn("responses", new Response(sse([prefix, complete(item, drawCall)])), quotaReason, true)
    await expectRejectedTurn("responses", new Response(sse([
      prefix, { type: "response.output_item.done", item, output_index: 0 }, complete(answer, drawCall),
    ])), quotaReason, true)
  })

test.each(protocols)("%s 明确限额优先于另一层的普通失败及用量说明", async protocol => {
  const secondary = { status: "failed", code: "info", message: "计费用量" }
  for (const [outer, inner] of [[secondary, quotaDetail], [quotaDetail, secondary]]) {
    const payload = await turn(protocol, drawCall).json()
    Object.assign(payload, outer)
    const call = protocol === "chat" ? payload.choices[0].message.tool_calls[0].function : payload.output[0]
    Object.assign(call, inner)
    await expectRejectedTurn(protocol, Response.json(payload), quotaReason)
    const event = protocol === "chat" ? payload : { type: "response.completed", response: payload }
    await expectRejectedTurn(protocol, new Response(sse([event])), quotaReason)
  }
})

test.each(["完成帧", "函数项"])("独立搜索回退时%s的限额优先于其他失败状态，保留搜索原因、不续答", async layer => {
  for (const hosted of [true, false]) {
    const output: object[] = hosted ? [{ ...hostedCall, status: "failed", error: { message: "搜索被拒绝 sk-fake" } }] : []
    if (layer === "函数项") output.push({ ...drawCall, error: quotaDetail })
    const event = {
      type: "response.completed", ...layer === "完成帧" ? quotaDetail : {},
      response: { success: false, code: "ok", message: "成功", output },
    }
    const post = vi.fn().mockResolvedValueOnce(responses(searchCall)).mockResolvedValueOnce(new Response(sse([event])))
      .mockResolvedValueOnce(responses(answer))
    const search = vi.fn(async () => Response.json({ message: "独立搜索未开放 sk-fake" }, { status: 404 }))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const chunks: ChatDelta[] = []
    await expect(async () => {
      for await (const chunk of streamResponses(options(), post, search, images)) chunks.push(chunk)
    }).rejects.toMatchObject({ ...quotaReason, status: 200 })
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toContain("HTTP 404 独立搜索未开放 [已隐藏]")
    if (hosted) expect(notice).toContain("HTTP 200 搜索被拒绝 [已隐藏]")
    expect(notice).not.toMatch(/sk-|成功/)
    expect(post).toHaveBeenCalledTimes(2)
    expect(search).toHaveBeenCalledOnce()
    expect(images.generate).not.toHaveBeenCalled()
  }
})

test.each(limits)("兼容接口同帧平铺限额 $code 优先于正常工具和其他元数据，不执行整批调用", async ({ detail, reason }) => {
  for (const streaming of [false, true]) for (const meta of metadata) {
    for (const layer of ["chunk", "choice", "message", "tool_call", "function", "跨层"]) {
      const payload = await turn("chat", searchCall, drawCall).json()
      const choice = payload.choices[0]
      const message = choice.message
      const call = message.tool_calls[1]
      if (streaming) {
        choice.delta = message
        delete choice.message
      }
      Object.assign(layer === "chunk" ? call.function : payload, meta)
      if (layer === "choice" || layer === "跨层") {
        // choice.message 是候选对象，错误说明由对象内或函数内补全。
        choice.code = detail.code
        Object.assign(layer === "choice" ? message : call.function, { message: detail.message })
      } else {
        Object.assign(layer === "chunk" ? payload : layer === "message" ? message : layer === "tool_call" ? call : call.function, detail)
      }
      const events = [{ choices: [{ delta: { content: "前文" } }] }, payload]
      await expectRejectedTurn("chat", streaming ? new Response(sse(events)) : Response.json(payload), reason, streaming)
    }
  }
})

test.each(limits)("Responses 完成帧平铺限额 $code 优先于正常工具和其他元数据，不执行整批调用", async ({ detail, reason }) => {
  for (const meta of metadata) {
    for (const [outer, inner, item] of [
      [detail, meta, {}], [meta, detail, {}], [meta, {}, detail],
      [meta, { code: detail.code }, { message: detail.message }],
      [meta, { message: detail.message }, { code: detail.code }],
    ]) {
      const response = { ...inner, output: [searchCall, { ...drawCall, ...item }] }
      await expectRejectedTurn("responses", new Response(sse([prefix, { type: "response.completed", ...outer, response }])), reason, true)
      if (outer !== detail) await expectRejectedTurn("responses", Response.json(response), reason)
    }
  }
})

test.each(limits)("Responses 调用项或参数分片平铺限额 $code，后续正常结束也不执行", async ({ detail, reason }) => {
  for (const fragment of [drawStart, drawDelta, drawDone, { ...drawStart, type: "response.output_item.done", item: drawCall }]) {
    const fields: object[] = [detail, { response: detail }, { code: detail.code, response: { message: detail.message } }]
    if ("item" in fragment) fields.push({ item: { ...fragment.item, ...detail } })
    for (const info of fields) {
      const events = [prefix, drawStart, { ...fragment, ...info }, complete(drawCall)]
      await expectRejectedTurn("responses", new Response(sse(events)), reason, true)
    }
  }
})

test.each([9, false, {}, []].map(type => ({ type })))("Responses 非字符串事件类型 $type 不掩盖明确错误和限额", async ({ type }) => {
  for (const fields of [{ error: quotaDetail }, { response: { error: quotaDetail } }, quotaDetail, { response: quotaDetail }]) {
    const events = [prefix, drawStart, drawDelta, { type, ...fields }, complete(drawCall)]
    await expectRejectedTurn("responses", new Response(sse(events)), quotaReason, true)
  }
})

test("Responses 已关联的调用不会因事件类型损坏而忽略错误项或无效参数", async () => {
  const item = { ...drawCall, id: "fc" }
  const added = { ...drawStart, item: { ...item, arguments: "" } }
  const failure = { type: false, output_index: 0, item: { id: "fc", status: "failed", error: quotaDetail } }
  await expectRejectedTurn("responses", new Response(sse([added, drawDelta, failure, complete(item)])), quotaReason)
  const invalid = { type: 9, output_index: 0, arguments: "" }
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([added, drawDelta, invalid, complete(item)])))
    .mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await collect(streamResponses(options(), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
})

test.each([9, false, {}, []].map(type => ({ type })))("Responses 事件类型 $type 损坏时不恢复调用项中的无效参数", async ({ type }) => {
  const item = { ...drawCall, id: "fc" }
  const added = { ...drawStart, item: { ...item, arguments: "" } }
  for (const value of [null, [], {}, false, ""]) for (const before of [[added, drawDelta], []]) {
    const invalid = { type, output_index: 0, item: { type: "function_call", id: "fc", arguments: value } }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([prefix, ...before, invalid, complete(item)])))
      .mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const chunks = await collect(streamResponses(options(), post, vi.fn(), images))
    expect(images.generate).not.toHaveBeenCalled()
    expect(chunks).toEqual([{ text: "前文" }, { text: "回答" }])
    expect(post.mock.calls[1][0].input.at(-1).output).toContain("参数无效")
  }
})

test("Responses 其他事件携带明确失败的函数项仍应保留错误说明，普通元数据不影响执行", async () => {
  for (const type of ["response.in_progress", "response.completed", undefined, false]) {
    const failed = { type, item: { ...drawCall, status: "failed", message: refused.message } }
    const events = [prefix, { ...failed, response: { output: [drawCall] } }, complete(drawCall)]
    await expectRejectedTurn("responses", new Response(sse(events)), { kind: "server", serverMessage: "渠道拒绝 [已隐藏]" }, true)
  }
  for (const type of [undefined, 9, false, {}, []]) {
    const note = { type, output_index: 0, ...metadata[1] }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([{ ...drawStart, item: count }, note, complete(count)])))
      .mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post))
    expect(chunks).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    expect(chunks.at(-1)).toEqual({ text: "回答" })
  }
})

test("Responses 参数纠错回放只保留调用信息，剔除原始诊断字段", async () => {
  const item = { ...drawCall, success: true, code: "debug", message: "原始诊断 sk-dummy", arguments: {} }
  const post = vi.fn().mockResolvedValueOnce(responses(item)).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await collect(streamResponses(options(), post, vi.fn(), images))
  expect(images.generate).not.toHaveBeenCalled()
  const retry = post.mock.calls[1][0].input
  expect(retry[1]).toEqual({ ...drawCall, arguments: "{}" })
  expect(retry.at(-1).output).toContain("参数无效")
  expect(JSON.stringify(retry)).not.toMatch(/原始诊断|sk-dummy/)
})

test.each(protocols)("%s 成功元数据同层出现 P5 拒绝原句时保留原分类与说明", async protocol => {
  for (const code of ["info", "ok", 200]) {
    const payload = await turn(protocol, drawCall).json()
    await expectRejectedTurn(protocol, Response.json({ ...payload, code, message: p5Message }),
      { kind: "context", serverMessage: p5Message })
  }
})

test("两协议限额码允许由另一层错误码补充说明，不误丢服务端原文", async () => {
  const info = { code: "invalid_request_error", message: "拒绝请求 sk-hidden" }
  const reason = { kind: "context", serverMessage: "拒绝请求 [已隐藏]" }
  const code = "context_length_exceeded"
  const event = { type: "response.failed", response: { status: "failed", code }, ...info }
  await expectRejectedTurn("responses", new Response(sse([event])), reason)
  await expectRejectedTurn("chat", Response.json({ code, choices: [{ status: "failed", message: info }] }), reason)
})

test.each(protocols)("%s 普通元数据、正文和函数参数中的限额示例不会阻止有效搜索", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const text = p5Message + " insufficient_user_quota context_length_exceeded"
  const query = { ...searchCall, arguments: JSON.stringify({ search_query: [{ q: text }] }) }
  for (const meta of metadata) {
    const payload = await turn(protocol, query).json()
    const event = protocol === "chat" ? payload : complete({ ...query, ...meta })
    const before = protocol === "chat" ? { choices: [{ delta: { content: text } }] } : { ...prefix, delta: text }
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([
      before, { ...event, ...meta, usage: { total_tokens: 30 } },
    ]))).mockResolvedValueOnce(turn(protocol))
    const search = vi.fn(async () => Response.json({ output: "结果" }))
    const chunks = await collect(stream(options({ protocol }), post, search))
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(chunks).toContainEqual({ text })
    expect(chunks.at(-1)).toEqual({ text: "回答" })
  }
})

test.each(["chunk", "choice", "message", "tool_call", "function"])(
  "兼容接口 %s 明确失败时保留原分类、脱敏说明和前文，整批不执行、不续答", async layer => {
    for (const mode of ["JSON", "流式消息", "流式分片", "正文后分片"]) {
      for (const failure of [{ error: quotaDetail }, { success: false }, ...terminalStatuses.map(status => ({ status }))]) {
        const payload = await turn("chat", searchCall, drawCall).json()
        const choice = payload.choices[0]
        const message = choice.message
        const call = message.tool_calls[1]
        if (mode.endsWith("分片")) {
          choice.delta = message
          delete choice.message
        }
        const target = layer === "chunk" ? payload : layer === "choice" ? choice : layer === "message" ? message :
          layer === "tool_call" ? call : call.function
        // choice.message 是候选消息对象，拒绝说明可在上层，不能用字符串覆盖候选消息。
        if (layer === "choice") payload.message = quotaDetail.message
        Object.assign(target, layer === "choice" ? { code: quotaDetail.code } : quotaDetail, failure)
        const before = mode === "正文后分片"
        const events = before ? [{ choices: [{ delta: { content: "前文" } }] }, payload] : [payload]
        const res = mode === "JSON" ? Response.json(payload) : new Response(sse(events))
        await expectRejectedTurn("chat", res, quotaReason, before)
      }
    }
  })

test("兼容接口缺少候选消息时保留内层错误，不把正常候选对象当成错误说明", async () => {
  const detail = { message: "free quota exceeded sk-dummy" }
  for (const choice of [
    { error: detail },
    { error: detail, message: { content: "不应采用" } },
    { error: detail, delta: { tool_calls: [] } },
  ]) {
    await expectRejectedTurn("chat", Response.json({ choices: [choice] }),
      { kind: "server", serverMessage: "free quota exceeded [已隐藏]" })
  }
  const payload = await turn("chat", drawCall).json()
  Object.assign(payload.choices[0], { status: "cancelled", code: "upstream_cancelled" })
  await expectRejectedTurn("chat", Response.json(payload), { kind: "server", serverMessage: "upstream_cancelled" })
})

test("兼容接口跨层补全拒绝原因，流中的拒绝不被后续正常结束覆盖", async () => {
  const payload = await turn("chat", drawCall).json()
  const call = payload.choices[0].message.tool_calls[0]
  payload.code = quotaDetail.code
  call.function.error = { message: quotaDetail.message }
  await expectRejectedTurn("chat", Response.json(payload), quotaReason)
  const events = [
    { choices: [{ delta: { content: "前文" } }] },
    { choices: [{ delta: { tool_calls: [call] } }], code: quotaDetail.code },
    { choices: [{ finish_reason: "stop" }] },
  ]
  await expectRejectedTurn("chat", new Response(sse(events)), quotaReason, true)
})

test("兼容接口的错误优先于异常调用列表，保留候选对象内的拒绝说明", async () => {
  const choice = { status: "failed", code: quotaDetail.code }
  for (const tool_calls of [{}, 1, true, []]) {
    const message = { message: quotaDetail.message, tool_calls }
    for (const payload of [
      { error: quotaDetail, choices: [{ message }] },
      { choices: [{ ...choice, message }] },
      { choices: [{ error: quotaDetail, message }] },
    ]) {
      await expectRejectedTurn("chat", Response.json(payload), quotaReason)
      await expectRejectedTurn("chat", new Response(sse([payload])), quotaReason)
    }
  }
})

const brokenCalls = [
  { layer: "调用列表", values: [false, 0, true, "oops", "", {}] },
  { layer: "调用成员", values: [null, false, 1, "a", [1]].map(value => [value]) },
  { layer: "函数对象", values: [null, false, 1, "a", [1]].map(value => [{ function: value }]) },
  { layer: "分片字段", values: [{ index: -1 }, { id: 1 }, { type: "unknown" }, { function: { name: 0 } }].map(value => [value]) },
]
test.each(brokenCalls)("兼容接口的 $layer 损坏时不执行同批或先前的生图，优先显示脱敏说明", async ({ values }) => {
  const valid = (await turn("chat", drawCall).json()).choices[0].message.tool_calls[0]
  for (const invalid of values) for (const detail of [undefined, quotaDetail]) {
    const reason = detail ? quotaReason : { kind: "server", serverMessage: undefined, message: "工具调用格式有误。" }
    const events = [
      { choices: [{ delta: { content: "前文", tool_calls: [valid] } }] },
      { choices: [{ delta: { tool_calls: invalid, ...detail } }] },
      { choices: [{ finish_reason: "stop" }] },
    ]
    await expectRejectedTurn("chat", new Response(sse(events)), reason, true)
    const tool_calls = Array.isArray(invalid) ? [valid, ...invalid] : invalid
    const payload = { ...detail, choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] }
    await expectRejectedTurn("chat", Response.json(payload), reason)
  }
})

test("兼容接口省略调用列表、null 或空数组的尾帧不影响合法分片和纯文字", async () => {
  for (const tool_calls of [undefined, null, []]) {
    const events = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "s", type: "function" }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "web_run", arguments: web.arguments } }] } }] },
      { choices: [{ delta: { tool_calls }, finish_reason: "tool_calls" }] },
    ]
    const reply = Response.json({ choices: [{ message: { content: "回答", tool_calls }, finish_reason: "stop" }] })
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(reply)
    const search = vi.fn(async () => Response.json({ output: "结果" }))
    const chunks = await collect(streamChatCompletions(options({ protocol: "chat" }), post, search))
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(chunks.at(-1)).toEqual({ text: "回答" })
  }
})

test.each(["stop", "tool_calls"])("兼容接口进行中的分片以 %s 正常结束仍执行一次", async finish_reason => {
  const events = [
    { status: "in_progress", choices: [{ delta: { tool_calls: [{
      index: 0, id: "s", type: "function", status: "in_progress", function: { name: "web_run", arguments: web.arguments },
    }] } }] },
    { status: "completed", choices: [{ finish_reason }] },
  ]
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(turn("chat"))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const chunks = await collect(streamChatCompletions(options({ protocol: "chat" }), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledTimes(2)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
})

test.each(["length", "content_filter", "error"])("兼容接口工具调用已因 %s 中断，后续正常结束仍禁止执行", async finish_reason => {
  const payload = await turn("chat", drawCall).json()
  const call = { choices: [{ delta: payload.choices[0].message }] }
  const interrupted = { ...quotaDetail, choices: [{ finish_reason }] }
  const prefix = { choices: [{ delta: { content: "前文" } }] }
  for (const finish of ["stop", "tool_calls"]) for (const chunks of [[call, interrupted], [interrupted, call]]) {
    const events = [prefix, ...chunks, { choices: [{ finish_reason: finish }] }]
    await expectRejectedTurn("chat", new Response(sse(events)), quotaReason, true)
  }
  // 只有文字、没有调用时保留原先的结束和 EOF 处理，被截断时加一条说明。
  const notice = { length: "回答达到长度上限，可能不完整。", content_filter: "回答被渠道的内容过滤截断。" }[finish_reason]
  for (const [events, activity] of [[[prefix]], [[prefix, { choices: [{ finish_reason }] }], notice],
    [[prefix, { choices: [{ finish_reason, error: { message: "上游说明" } }] }], undefined]] as const) {
    const post = vi.fn(async () => new Response(sse([...events])))
    const run = collect(streamChatCompletions(options({ protocol: "chat" }), post, vi.fn()))
    if (events.length === 2 && "error" in events[1].choices[0]) await expect(run).rejects.toThrow("上游说明")
    else expect(await run).toEqual([{ text: "前文" }, ...activity ? [{ activity }] : []])
    expect(post).toHaveBeenCalledOnce()
  }
})

test.each(["added", "done", "completed"])("Responses 函数在 %s 明确终止，后续完成项不能恢复调用", async phase => {
  for (const status of terminalStatuses) for (const before of [true, false]) {
    const item = { ...drawCall, ...quotaDetail, status }
    const events: object[] = before ? [{ type: "response.output_text.delta", delta: "前文" }] : []
    if (phase !== "completed") events.push({ type: "response.output_item." + phase, output_index: 1, item })
    events.push(complete(searchCall, phase === "completed" ? item : { ...drawCall, status: "completed" }))
    await expectRejectedTurn("responses", new Response(sse(events)), quotaReason, before)
  }
})

test("Responses 函数拒绝说明与错误码分在事件和函数项中时合并，未完成的项不执行", async () => {
  const item = { ...drawCall, code: quotaDetail.code }
  for (const failure of [{ item: { ...item, status: "incomplete" } }, { item, status: "cancelled" }]) {
    const events = [
      { type: "response.output_item.done", output_index: 0, message: quotaDetail.message, ...failure },
      complete({ ...drawCall, status: "completed" }),
    ]
    await expectRejectedTurn("responses", new Response(sse(events)), quotaReason)
  }
})

test.each(["delta", "done"])("Responses 函数参数 %s 分片报告终止后不可恢复执行", async phase => {
  for (const status of terminalStatuses) {
    const failed = { status, code: "context_length_exceeded", message: "上下文限制 sk-test-dummy" }
    for (const failure of [failed, { response: failed }]) {
      const events = [
        { type: "response.output_text.delta", delta: "前文" },
        { type: "response.output_item.added", output_index: 0, item: { ...drawCall, status: "in_progress", arguments: "" } },
        { type: "response.function_call_arguments." + phase, output_index: 0, arguments: drawCall.arguments, ...failure },
        complete({ ...drawCall, status: "completed" }),
      ]
      await expectRejectedTurn("responses", new Response(sse(events)),
        { kind: "context", serverMessage: "上下文限制 [已隐藏]" }, true)
    }
  }
})

test("独立搜索回退后函数参数流报告失败，单独保留函数错误，不按搜索失败重发", async () => {
  for (const type of ["response.function_call_arguments.delta", "response.function_call_arguments.done"]) {
    const post = vi.fn().mockResolvedValueOnce(responses(searchCall)).mockResolvedValueOnce(new Response(sse([
      { type: "response.output_item.added", output_index: 0, item: { ...drawCall, status: "in_progress" } },
      { type, output_index: 0, status: "failed", message: "function failed sk-dummy" },
      complete({ ...drawCall, status: "completed" }),
    ]))).mockResolvedValueOnce(responses(answer))
    const search = vi.fn(async () => Response.json({ message: "未开放 sk-dummy" }, { status: 404 }))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const chunks: ChatDelta[] = []
    await expect(async () => {
      for await (const chunk of streamResponses(options(), post, search, images)) chunks.push(chunk)
    }).rejects.toMatchObject({ kind: "server", status: 200, serverMessage: "function failed [已隐藏]" })
    expect(chunks.map(c => c.activity).join("")).toBe("独立搜索不可用：HTTP 404 未开放 [已隐藏]")
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(images.generate).not.toHaveBeenCalled()
  }
})

test("Responses 完成事件或响应明确终止时保留说明，不执行残留调用", async () => {
  for (const status of terminalStatuses) {
    const final = complete(drawCall)
    const failure = { status, ...quotaDetail }
    const events = [{ ...final, ...failure }, { ...final, response: { ...final.response, ...failure } }]
    for (const event of events) await expectRejectedTurn("responses", new Response(sse([event])), quotaReason)
    await expectRejectedTurn("responses", Response.json({ output: [drawCall], ...failure }), quotaReason)
  }
})

test("Responses 最终函数项拒绝时从响应或事件补全错误说明，保留原分类", async () => {
  const rejected = { ...drawCall, code: quotaDetail.code, status: "cancelled" }
  const response = { output: [rejected], message: quotaDetail.message }
  await expectRejectedTurn("responses", Response.json(response), quotaReason)
  for (const event of [
    { type: "response.completed", response },
    { ...complete(rejected), message: quotaDetail.message },
  ]) await expectRejectedTurn("responses", new Response(sse([event])), quotaReason)
})

test.each(protocols.flatMap(protocol => [refused, failedStatus].map(failure => ({ protocol, failure }))))(
  "$protocol 独立搜索、生图、改图的明确拒绝不会当成成功或空结果（$failure）", async ({ protocol, failure }) => {
    const stream = protocol === "chat" ? streamChatCompletions : streamResponses
    const input = options({ protocol, editableImages: [{ role: "user", image: "data:image/png;base64,YQ==" }] })
    const edit = { ...drawCall, name: "edit_image", arguments: '{"prompt":"落日","image_id":"img1"}' }
    for (const call of [searchCall, drawCall, edit]) {
      for (const extra of [{}, { output: "不应采用", data: [{ b64_json: "YQ==" }] }]) {
        const post = vi.fn().mockResolvedValueOnce(turn(protocol, call)).mockResolvedValueOnce(turn(protocol))
        const endpoint = vi.fn(async () => Response.json({ ...failure, ...extra }))
        const chunks = await collect(stream(input, post, endpoint, { generate: endpoint, edit: endpoint }))
        expect(endpoint).toHaveBeenCalledOnce()
        const body = JSON.stringify(post.mock.calls[1][0])
        expect(chunks.map(chunk => chunk.activity).join("")).toContain("HTTP 200 渠道拒绝 [已隐藏]")
        expect(body).toContain("HTTP 200 渠道拒绝 [已隐藏]")
        expect(JSON.stringify(chunks) + body).not.toContain("sk-dummy")
        expect(chunks.at(-1)).toEqual({ text: "回答" })
      }
    }
  })

test.each(protocols.flatMap(protocol => [refused, failedStatus, { error: { message: refused.message } }]
  .map(failure => ({ protocol, failure }))))("$protocol 函数自身拒绝时整批停止，不生图、不回放（$failure）",
  async ({ protocol, failure }) => {
    for (const mode of ["JSON", "流式", "流中分片"]) {
      const stream = protocol === "chat" ? streamChatCompletions : streamResponses
      const payload = await turn(protocol, drawCall, { ...drawCall, call_id: "second" }).json()
      const calls = protocol === "chat" ? payload.choices[0].message.tool_calls : payload.output
      Object.assign(calls[1], failure)
      const events = mode === "流中分片" ? protocol === "chat"
        ? [{ choices: [{ delta: { tool_calls: calls } }] }, { choices: [{ finish_reason: "tool_calls" }] }]
        : [{ type: "response.output_item.done", output_index: 1, item: calls[1] }, complete(drawCall)]
        : [protocol === "chat" ? payload : complete(...calls)]
      const post = vi.fn().mockResolvedValueOnce(mode === "JSON" ? Response.json(payload) : new Response(sse(events)))
        .mockResolvedValueOnce(turn(protocol))
      const images = { generate: vi.fn(), edit: vi.fn() }
      await expect(collect(stream(options({ protocol }), post, vi.fn(), images)))
        .rejects.toMatchObject({ status: 200, kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
      expect(post).toHaveBeenCalledOnce()
      expect(images.generate).not.toHaveBeenCalled()
    }
  })

test.each(protocols)("%s 顶层 status:failed 且带有生图调用，不执行、不续答", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const payload = { ...await turn(protocol, drawCall).json(), ...failedStatus }
  const event = protocol === "chat" ? payload : { ...complete(drawCall), ...failedStatus }
  for (const res of [Response.json(payload), new Response(sse([event]))]) {
    const post = vi.fn().mockResolvedValueOnce(res).mockResolvedValueOnce(turn(protocol))
    const images = { generate: vi.fn(), edit: vi.fn() }
    await expect(collect(stream(options({ protocol }), post, vi.fn(), images)))
      .rejects.toMatchObject({ status: 200, kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
    expect(post).toHaveBeenCalledOnce()
    expect(images.generate).not.toHaveBeenCalled()
  }
})

test.each(protocols.flatMap(protocol =>
  ["JSON", "流中拒绝", "终态拒绝", "正文后拒绝", "拒绝后 EOF"].map(mode => ({ protocol, mode }))
))("$protocol $mode 的 success:false 优先于工具调用，保留已输出内容且不重试", async ({ protocol, mode }) => {
  await login()
  const payload = await turn(protocol, drawCall).json()
  const terminal = protocol === "responses" ? complete(drawCall) : payload
  const partial = protocol === "responses" ? { type: "response.output_text.delta", delta: "半句" }
    : { choices: [{ delta: { content: "半句" } }] }
  const events = mode === "流中拒绝" ? [refused, terminal] : mode === "终态拒绝" ? [{ ...terminal, ...refused }]
    : mode === "正文后拒绝" ? [partial, refused, terminal] : [partial, refused]
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(mode === "JSON" ? Response.json({ ...payload, ...refused }) : new Response(sse(events)))
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: "YQ==" }] }))
    .mockResolvedValueOnce(turn(protocol))
  vi.stubGlobal("fetch", fetchMock)
  const chunks: ChatDelta[] = []
  await expect(async () => {
    for await (const chunk of apiClient.streamChat(options({ protocol }))) chunks.push(chunk)
  }).rejects.toMatchObject({ status: 200, kind: "server", serverMessage: "渠道拒绝 [已隐藏]" })
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(chunks).toEqual(events[0] === partial && mode !== "JSON" ? [{ text: "半句" }] : [])
})

test("Responses 终态 response 的 success:false 也优先于生图，字符串和缺省标志不影响已有成功路径", async () => {
  const event = complete(drawCall)
  const post = vi.fn(async () => new Response(sse([{ ...event, response: { ...event.response, ...refused } }])))
  const images = { generate: vi.fn(), edit: vi.fn() }
  await expect(collect(streamResponses(options(), post, undefined, images)))
    .rejects.toMatchObject({ status: 200, serverMessage: "渠道拒绝 [已隐藏]" })
  expect(images.generate).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledOnce()
  for (const protocol of ["responses", "chat"] as const) {
    const stream = protocol === "chat" ? streamChatCompletions : streamResponses
    const payload = await turn(protocol).json()
    const ok = vi.fn(async () => Response.json({ ...payload, success: "false" }))
    expect(await collect(stream(options({ protocol }), ok, vi.fn()))).toEqual([{ text: "回答" }])
  }
})

test.each(["JSON", "空数组", "流中拒绝", "终态拒绝"])("回退遇到明确拒绝（%s），显示两次原因后仅关闭搜索续答", async mode => {
  const terminal = complete(drawCall)
  const res = mode === "JSON" ? Response.json(refused) : mode === "空数组" ? Response.json({ ...refused, output: [] })
    : new Response(sse(mode === "流中拒绝" ? [refused, terminal] : [{ ...terminal, response: { ...terminal.response, ...refused } }]))
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(res).mockResolvedValueOnce(responses(answer))
  const images = { generate: vi.fn(), edit: vi.fn() }
  const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported(), images))
  expect(post).toHaveBeenCalledTimes(3)
  expect(images.generate).not.toHaveBeenCalled()
  expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*自带搜索.*HTTP 200 渠道拒绝 \[已隐藏\]/)
  expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls[2][0])).not.toMatch(/sk-dummy|generate_image.*落日/)
  expect(post.mock.calls[2][0]).not.toHaveProperty("tool_choice")
  expect(post.mock.calls[2][0].tools).not.toContainEqual({ type: "web_search" })
  expect(chunks.at(-1)).toEqual({ text: "回答" })
})

test.each([true, false])("回退后上下文过长或余额不足不重发，保留两次说明和分类（必用 %s）", async forced => {
  for (const [kind, code, status] of [
    ["context", "context_length_exceeded", 413], ["quota", "insufficient_user_quota", 403],
  ] as const) {
    const failure = { code, message: "拒绝续答 sk-private" }
    for (const res of [
      Response.json({ error: failure }, { status }), Response.json({ error: failure }),
      new Response(sse([{ type: "response.failed", response: { error: failure } }])),
      Response.json({ success: false, ...failure, output: [drawCall] }), new Response(sse([{ success: false, ...failure }])),
    ]) {
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(res)
      const search = vi.fn(async () => Response.json({ message: "独立搜索未开放 sk-secret" }, { status: 404 }))
      const chunks: ChatDelta[] = []
      await expect(async () => {
        for await (const chunk of streamResponses(options({ requiredTools: forced ? ["web_search"] : [] }), post, search)) chunks.push(chunk)
      }).rejects.toMatchObject({ status: res.status, kind, serverMessage: "拒绝续答 [已隐藏]" })
      expect(post).toHaveBeenCalledTimes(2)
      expect(chunks.map(c => c.activity).join("").match(/HTTP 404 独立搜索未开放 \[已隐藏\]/g)).toHaveLength(1)
      expect(JSON.stringify(chunks)).not.toMatch(/sk-secret|sk-private|拒绝续答/)
    }
  }
})

test.each([
  { evidence: "搜索事件", events: [{ type: "response.web_search_call.searching" }, complete(answer)] },
  { evidence: "搜索项", events: [complete(hostedCall, answer)] },
  { evidence: "来源事件", events: [citationEvent, complete(answer)] },
  { evidence: "最终来源", events: [complete(cited)] },
  { evidence: "P4 流式及最终来源", events: [
    { type: "response.output_text.delta", delta: "今天晴" }, citationEvent, complete(cited),
  ] },
  { evidence: "非流式来源", events: null },
])("指定联网仅凭有效的「$evidence」即可确认，来源不重复", async ({ evidence, events }) => {
  const post = vi.fn(async () => events ? new Response(sse(events)) : responses(cited))
  const chunks = await collect(streamResponses(options({ tool: "web_search", builtinSearch: true }), post))
  expect(post).toHaveBeenCalledOnce()
  expect(chunks.filter(delta => delta.text)).toHaveLength(1)
  expect(chunks.filter(delta => delta.activity)).toEqual([])
  expect(chunks.filter(delta => delta.source)).toEqual(evidence.includes("来源")
    ? [{ source: { url: annotation.url, title: annotation.title } }] : [])
})

test("不安全的引用和明确失败的搜索项或事件不能确认已联网", async () => {
  const failed = { ...hostedCall, status: "failed" }
  const started = { type: "response.web_search_call.in_progress", item_id: failed.id }
  for (const events of [
    [complete(failed, answer)],
    [started, complete(failed, answer)],
    [started, { type: "response.web_search_call.failed", item_id: failed.id }, complete(answer)],
    ...["javascript:alert(1)", "https://name:pwd@weather.example.test", ""].map(url => [
      { ...citationEvent, annotation: { ...annotation, url } },
      complete({ ...answer, content: [{ text: "回答", annotations: [{ ...annotation, url }] }] }),
    ]),
  ]) {
    const post = vi.fn(async () => new Response(sse(events)))
    await expect(collect(streamResponses(options({ tool: "web_search", builtinSearch: true }), post)))
      .rejects.toThrow(/无法确认已联网|搜索失败/)
    expect(post).toHaveBeenCalledOnce()
  }
})

test.each([403, 429, 503, "流内失败", "网络中断"] as const)("回退自带搜索遇到 %s，显示两条脱敏原因并关闭搜索续答", async failure => {
  await login()
  const error = { message: "搜索服务维护 sk-hidden (request id: 9876)" }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(responses(searchCall)).mockResolvedValueOnce(unsupported())
  if (typeof failure === "number") fetchMock.mockResolvedValueOnce(Response.json({ error }, { status: failure }))
  else if (failure === "流内失败") fetchMock.mockResolvedValueOnce(new Response(sse([
    { type: "response.web_search_call.searching" }, { type: "response.failed", response: { status: "failed", error } },
  ])))
  else fetchMock.mockRejectedValueOnce(new TypeError("网络不可达"))
  fetchMock.mockResolvedValueOnce(responses(answer))
  vi.stubGlobal("fetch", fetchMock)
  const chunks = await collect(apiClient.streamChat(options({ requiredTools: ["web_search"] })))
  const notice = chunks.map(chunk => chunk.activity).join("")
  expect(notice).toContain("独立搜索")
  expect(notice).toContain("HTTP 500 channel does not support /v1/alpha/search")
  expect(notice).toContain("自带搜索")
  if (failure === "网络中断") expect(notice).toContain("网络连接中断")
  else {
    expect(notice).toContain("HTTP " + (typeof failure === "number" ? failure : 200))
    expect(notice).toContain("搜索服务维护 [已隐藏]")
  }
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(chunks.filter(chunk => chunk.source)).toHaveLength(0)
  expect(fetchMock).toHaveBeenCalledTimes(4)
  const body = String(fetchMock.mock.calls[3][1]?.body)
  expect(JSON.parse(body)).not.toHaveProperty("tool_choice")
  expect(JSON.stringify(JSON.parse(body).tools ?? [])).not.toMatch(/web_search|web_run/)
  expect(body).toContain("未能联网")
  expect(JSON.stringify(chunks) + body).not.toMatch(/sk-hidden|request id|9876/)
})

test.each([true, false])("回退后只有无来源的回答时直接保留回答和两条原因（必用 %s）", async forced => {
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options({ requiredTools: forced ? ["web_search"] : [] }), post, async () => unsupported()))
  expect(post).toHaveBeenCalledTimes(2)
  expect(chunks.filter(delta => delta.text)).toEqual([{ text: "回答" }])
  const notice = chunks.map(chunk => chunk.activity).join("")
  expect(notice).toContain("独立搜索")
  expect(notice).toContain("HTTP 500 channel does not support /v1/alpha/search")
  expect(notice).toContain("自带搜索")
  expect(notice).toContain("无法确认已联网")
})

test("回退时收到部分正文后断流，保留正文与两条原因，不重发", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
    { type: "response.output_text.delta", delta: "部分正文" },
  ])))
  const chunks: ChatDelta[] = []
  await expect(async () => {
    for await (const chunk of streamResponses(options(), post, async () => unsupported())) chunks.push(chunk)
  }).rejects.toThrow(/未完整返回/)
  expect(post).toHaveBeenCalledTimes(2)
  expect(chunks).toContainEqual({ text: "部分正文" })
  const notice = chunks.map(chunk => chunk.activity).join("")
  expect(notice).toContain("HTTP 500 channel does not support /v1/alpha/search")
  expect(notice).toMatch(/自带搜索.*未完整返回/)
})

test("回退自带搜索时登录失效或请求过长仍终止，其他对话的接口错误不重试", async () => {
  for (const status of [401, 413, 503]) {
    await login()
    const fetchMock = vi.fn<typeof fetch>()
    if (status !== 503) fetchMock.mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(unsupported())
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: "对话被拒绝" } }, { status }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(collect(apiClient.streamChat(options({ builtinSearch: status === 503 })))).rejects.toMatchObject({ status })
    expect(fetchMock).toHaveBeenCalledTimes(status === 503 ? 1 : 3)
    if (status === 401) expect(authStore.getSession()).toBeNull()
  }
})

test("回退自带搜索时请求可能已计费，不再重发", async () => {
  await login()
  const message = "与 New API 的连接中断，回答没有收完。渠道可能已计费。"
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(unsupported())
    .mockResolvedValueOnce(Response.json({ error: { message } }, { status: 502 }))
  vi.stubGlobal("fetch", fetchMock)
  await expect(collect(apiClient.streamChat(options()))).rejects.toMatchObject({ status: 502, message })
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

test("回退自带搜索失败后立即停止，不再继续请求", async () => {
  const controller = new AbortController()
  const post = vi.fn().mockResolvedValueOnce(responses(web))
    .mockResolvedValueOnce(Response.json({ error: { message: "服务维护" } }, { status: 503 }))
  const chunks: ChatDelta[] = []
  await expect(async () => {
    for await (const chunk of streamResponses(options({ signal: controller.signal }), post, async () => unsupported())) {
      chunks.push(chunk)
      if (chunk.activity) controller.abort()
    }
  }).rejects.toMatchObject({ name: "AbortError" })
  expect(chunks.at(-1)?.activity).toContain("HTTP 503")
  expect(post).toHaveBeenCalledTimes(2)
})

test("第三轮独立搜索不受支持时保留末轮无工具作答，不添加第五轮", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(count)).mockResolvedValueOnce(responses(count))
    .mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
  expect(post).toHaveBeenCalledTimes(4)
  expect(post.mock.calls[3][0]).not.toHaveProperty("tools")
  expect(post.mock.calls[3][0]).not.toHaveProperty("tool_choice")
  expect(post.mock.calls[3][0].input.at(-1).output).toContain("未能联网")
  expect(chunks.map(delta => delta.activity).join("")).toMatch(/HTTP 500 channel does not support.*最后一轮.*自带搜索/)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
})

test("独立搜索保留 HTTP 200 错误的脱敏说明，无说明的空结果沿用原提示", async () => {
  for (const [payload, message] of [
    [{ error: { message: "检索失败 sk-private" } }, "HTTP 200 检索失败 [已隐藏]"],
    [{ output: " " }, "搜索未返回可用内容。"],
  ] as const) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post, async () => Response.json(payload)))
    expect(chunks).toContainEqual({ searching: "", activity: "联网搜索不可用：" + message })
    expect(post.mock.calls[1][0].input.at(-1).output).toContain(message)
    expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls)).not.toContain("sk-private")
  }
})

const emptySearchError = { code: "not_supported", message: "channel does not support /v1/alpha/search sk-dummy" }

test.each(protocols)("%s 独立搜索空结果优先显示平铺说明，原提示和有内容的成功响应保持不变", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const details of [{ message: "检索繁忙 sk-hidden" }, { code: "search_busy", message: "检索繁忙 sk-hidden", output: " " }]) {
    const post = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
    const search = vi.fn(async () => Response.json(details))
    const chunks = await collect(stream(options({ protocol }), post, search))
    expect(chunks).toContainEqual({ searching: "", activity: "联网搜索不可用：HTTP 200 检索繁忙 [已隐藏]" })
    expect(chunks.at(-1)).toEqual({ text: "回答" })
    const body = JSON.stringify(post.mock.calls[1][0])
    expect(body).toContain("HTTP 200 检索繁忙 [已隐藏]")
    expect(body).not.toContain("sk-hidden")
    expect(post).toHaveBeenCalledTimes(2)
    expect(search).toHaveBeenCalledOnce()
  }
  for (const code of ["ok", 200, "200"]) {
    const data = { code, message: "成功", output: "检索结果" }
    expect(await readSearch(Response.json(data))).toEqual({ output: "检索结果", sources: [] })
  }
})

test.each(["incomplete", "cancelled", "canceled"])("独立搜索状态 %s 不能将旧结果和来源带回对话", async status => {
  for (const protocol of protocols) {
    const stream = protocol === "chat" ? streamChatCompletions : streamResponses
    const post = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
    const search = vi.fn(async () => Response.json({
      status, message: "操作未完成 sk-dummy", output: "过期结果", results: [annotation],
    }))
    const chunks = await collect(stream(options({ protocol }), post, search))
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(chunks).toContainEqual({ searching: "", activity: "联网搜索不可用：HTTP 200 操作未完成 [已隐藏]" })
    expect(chunks.filter(chunk => chunk.source)).toEqual([])
    const input = JSON.stringify(post.mock.calls[1][0])
    expect(input).toContain("HTTP 200 操作未完成 [已隐藏]")
    expect(input + JSON.stringify(chunks)).not.toMatch(/sk-dummy|过期结果/)
  }
})

test.each([true, false])("独立搜索 HTTP 200 无内容且说明不支持时，仍按本次要求切换自带搜索（必用 %s）", async forced => {
  const onSearchMode = vi.fn()
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(cited))
  const search = vi.fn(async () => Response.json(emptySearchError))
  const request = options({ requiredTools: forced ? ["web_search"] : [], onSearchMode })
  const chunks = await collect(streamResponses(request, post, search))
  expect(onSearchMode).toHaveBeenCalledExactlyOnceWith("builtin")
  expect(search).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledTimes(2)
  const next = post.mock.calls[1][0]
  expect(next.tools).toContainEqual({ type: "web_search" })
  expect(next.tool_choice).toEqual(forced ? { type: "web_search" } : undefined)
  expect(JSON.stringify(next) + JSON.stringify(chunks)).not.toContain("sk-dummy")
  expect(chunks.filter(c => c.activity)).toHaveLength(0)
  expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
})

test.each([
  ["filter not supported", "", false],
  ["parameter not supported", "", false],
  ["response_length not supported", "", false],
  ["open not supported", "", false],
  ["channel does not support find", "", false],
  ["search_query not supported", "", false],
  ["channel does not support the domains filter", "", false],
  ["/v1/alpha/search parameter recency not supported", "", false],
  ["not supported", "context_length_exceeded", false],
  ["channel does not support /v1/alpha/search", "insufficient_user_quota", false],
  ["not supported", "", true],
  ["channel does not support", "", true],
  ["channel does not support /v1/alpha/search (check parameters)", "", true],
  ["/v1/alpha/search not supported (check parameters)", "", true],
  ["/v1/alpha/search not supported", "", true],
] as const)("独立搜索平铺说明「%s」和代码「%s」只在渠道不支持时记住切换", async (message, code, fallback) => {
  const onSearchMode = vi.fn()
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(fallback ? cited : answer))
  const search = vi.fn(async () => Response.json({ code, message }))
  const chunks = await collect(streamResponses(options({ onSearchMode }), post, search))
  expect(onSearchMode).toHaveBeenCalledTimes(fallback ? 1 : 0)
  if (fallback) expect(post.mock.calls[1][0].tools).toContainEqual({ type: "web_search" })
  else {
    expect(chunks.map(c => c.activity).join("")).toContain(message)
    expect(post.mock.calls[1][0].tools).not.toContainEqual({ type: "web_search" })
  }
  expect(post).toHaveBeenCalledTimes(2)
  expect(search).toHaveBeenCalledOnce()
})

test.each([
  ["ref_id", { open: [{ ref_id: "https://example.test/" }] }],
  ["lineno", { open: [{ ref_id: "https://example.test/", lineno: 7 }] }],
  ["pattern", { find: [{ ref_id: "https://example.test/", pattern: "雨" }] }],
  ["q", commands], ["external_web_access", commands],
] as const)("独立搜索实际请求参数 %s 不受支持时不记忆渠道切换", async (field, args) => {
  const post = vi.fn().mockResolvedValueOnce(responses({ ...web, arguments: JSON.stringify(args) }))
    .mockResolvedValueOnce(responses(answer))
  const onSearchMode = vi.fn()
  const search = vi.fn(async () => Response.json({ message: field + " not supported" }))
  const chunks = await collect(streamResponses(options({ onSearchMode }), post, search))
  expect(search).toHaveBeenCalledOnce()
  expect(onSearchMode).not.toHaveBeenCalled()
  expect(chunks.map(c => c.activity).join("")).toContain("HTTP 200 " + field + " not supported")
  expect(post.mock.calls[1][0].tools).not.toContainEqual({ type: "web_search" })
})

const noAnswer = [
  { code: "not_supported", kind: "server" },
  { code: "context_length_exceeded", kind: "context" },
  { code: "insufficient_user_quota", kind: "quota" },
]
function emptyResponses(code: string, message: string) {
  const type = "response.completed"
  const response = { status: "completed", output: [] }
  return [
    Response.json({ code, message }),
    Response.json({ code, message, output: [] }),
    new Response(sse([{ type, response: { ...response, code, message } }])),
    new Response(sse([{ type, code, message, response }])),
    new Response(sse([{ type, code, response: { ...response, message } }])),
    new Response(sse([{ type, message, response: { ...response, code } }])),
  ]
}

test.each(noAnswer)("回退自带搜索 HTTP 200 空结果区分 $kind，保留两次原因，只在允许时续答", async ({ kind, code }) => {
  for (const forced of [true, false]) for (const response of emptyResponses(code, "web_search not supported sk-dummy")) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(response)
      .mockResolvedValueOnce(responses(answer))
    const chunks: ChatDelta[] = []
    const run = async () => {
      const request = options({ requiredTools: forced ? ["web_search"] : [] })
      for await (const chunk of streamResponses(request, post, async () => unsupported())) chunks.push(chunk)
    }
    if (kind === "server") {
      await run()
      expect(chunks.map(c => c.activity).join("")).toContain("自带搜索：HTTP 200 web_search not supported [已隐藏]")
      expect(chunks.at(-1)).toEqual({ text: "回答" })
      const last = post.mock.calls[2][0]
      expect(last).not.toHaveProperty("tool_choice")
      expect(last.tools).not.toContainEqual({ type: "web_search" })
      expect(last.input.at(-1).output).toContain("未能联网")
    } else {
      await expect(run()).rejects.toMatchObject({ kind, status: 200, serverMessage: "web_search not supported [已隐藏]" })
      expect(chunks.map(c => c.activity).join("")).not.toContain("web_search not supported")
    }
    expect(post).toHaveBeenCalledTimes(kind === "server" ? 3 : 2)
    expect(chunks.map(c => c.activity).join("")).toContain("HTTP 500 channel does not support /v1/alpha/search")
    expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls)).not.toMatch(/sk-dummy|request id/)
  }
})

test.each(noAnswer)("Responses HTTP 200 无有效结果时保留 $kind 分类、状态和脱敏说明", async ({ kind, code }) => {
  const message = "请求被拒绝 sk-note"
  const reason = { kind, serverMessage: "请求被拒绝 [已隐藏]" }
  for (const response of emptyResponses(code, message)) await expectRejectedTurn("responses", response, reason)
})

const emptyItems = [
  { type: "message", content: [] },
  { type: "message", content: [{ type: "output_text", text: "" }] },
  { type: "message", content: [{ type: "output_text", text: "   " }] },
  { type: "reasoning", summary: [] },
  null,
]
test.each(noAnswer)("Responses 空项目和纯空白不掩盖 $kind 原因，自动和指定回退仍遵守续答条件", async ({ kind, code }) => {
  const message = "回退被拒绝 sk-dummy"
  const reason = { kind, status: 200, serverMessage: "回退被拒绝 [已隐藏]" }
  for (const item of emptyItems) for (const mode of ["普通", "自动", "指定"]) {
    const data = { code, message, output: [item] }
    for (const res of [Response.json(data), new Response(sse([{ type: "response.completed", response: data }]))]) {
      if (mode === "普通") {
        await expectRejectedTurn("responses", res, reason)
        continue
      }
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(res).mockResolvedValueOnce(responses(answer))
      const chunks: ChatDelta[] = []
      const run = async () => {
        const request = options({ requiredTools: mode === "指定" ? ["web_search"] : [] })
        for await (const chunk of streamResponses(request, post, async () => unsupported())) chunks.push(chunk)
      }
      if (kind === "server") {
        await run()
        expect(chunks.map(c => c.activity).join("")).toContain("自带搜索：HTTP 200 回退被拒绝 [已隐藏]")
        expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
      } else await expect(run()).rejects.toMatchObject(reason)
      expect(post).toHaveBeenCalledTimes(kind === "server" ? 3 : 2)
      expect(chunks.map(c => c.activity).join("")).toContain("HTTP 500 channel does not support /v1/alpha/search")
    }
  }
})

test.each(["context_length_exceeded", "insufficient_user_quota"])("空终态的 %s 阻止两协议恢复待执行的生图分片", async code => {
  const kind = code === "context_length_exceeded" ? "context" : "quota"
  const message = "拒绝工具 sk-hidden"
  const expected = { kind, serverMessage: "拒绝工具 [已隐藏]" }
  const start = { type: "response.output_item.added", item: drawCall, output_index: 0 }
  const chatCall = await turn("chat", drawCall).json()
  for (const output of [undefined, []]) {
    await expectRejectedTurn("responses", new Response(sse([
      start, { type: "response.completed", code, response: { output, message } },
    ])), expected)
  }
  for (const call of [chatCall, await turn("chat", searchCall).json()]) {
    const error = { choices: [], code, message }
    for (const events of [[call, error], [error, call]]) await expectRejectedTurn("chat", new Response(sse(events)), expected)
  }
})

test.each(noAnswer)("仅有失败搜索项时，保留完成帧的 $kind 说明和独立接口失败原因", async ({ code, kind }) => {
  const item = { ...hostedCall, status: "failed", error: { message: "检索失败 sk-secret" } }
  const data = { output: [item], code, message: "被拒绝 sk-hidden" }
  for (const res of [Response.json(data), new Response(sse([{ type: "response.completed", response: data }]))]) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(res).mockResolvedValueOnce(responses(answer))
    const chunks: ChatDelta[] = []
    const run = async () => {
      for await (const chunk of streamResponses(options(), post, async () => unsupported())) chunks.push(chunk)
    }
    if (kind === "server") {
      await run()
      expect(chunks.map(c => c.activity).join("")).toContain("HTTP 200 被拒绝 [已隐藏]")
      expect(chunks.at(-1)).toEqual({ text: "回答" })
    } else await expect(run()).rejects.toMatchObject({ status: 200, kind, serverMessage: "被拒绝 [已隐藏]" })
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/HTTP 500 channel does not support.*HTTP 200 检索失败 \[已隐藏\]/)
    expect(notice).not.toMatch(/sk-hidden|sk-secret/)
    expect(post).toHaveBeenCalledTimes(kind === "server" ? 3 : 2)
  }
})

test.each(["context_length_exceeded", "insufficient_user_quota"])("兼容空帧的 %s 不被后续用量帧的成功说明覆盖", async code => {
  const kind = code === "context_length_exceeded" ? "context" : "quota"
  const events = [
    { choices: [], code, message: "拒绝调用 sk-hidden" },
    { choices: [], usage: { total_tokens: 0 }, code: "ok", message: "OK" },
  ]
  await expectRejectedTurn("chat", new Response(sse(events)), { kind, serverMessage: "拒绝调用 [已隐藏]" })
})

test.each(["context_length_exceeded", "insufficient_user_quota"])(
  "空终态不同层级同时声明成功与 %s 时，保留拒绝说明并阻止生图", async code => {
    const expected = { kind: code === "context_length_exceeded" ? "context" : "quota", serverMessage: "Denied [已隐藏]" }
    const denial = { code, message: "Denied sk-dummy" }
    const start = { type: "response.output_item.added", item: drawCall, output_index: 0 }
    const chatCall = await turn("chat", drawCall).json()
    for (const meta of [
      { code: "ok", message: "成功" }, { code: 200, message: "OK" }, { code: "ok" },
      { code: "0", message: "内层说明" }, { code: "other", message: "无关说明" },
    ]) {
      for (const [outer, inner] of [[denial, meta], [meta, denial]]) {
        await expectRejectedTurn("responses", new Response(sse([
          start, { type: "response.completed", ...outer, response: { ...inner, output: [] } },
        ])), expected)
        await expectRejectedTurn("chat", new Response(sse([
          chatCall, { ...outer, choices: [{ ...inner, finish_reason: "stop" }] },
        ])), expected)
      }
    }
  },
)

test.each([
  { code: "ok", message: "成功" },
  { code: "0", message: "success" },
  { code: "other", message: "计费用量" },
])("兼容空帧中只有用量的说明 $code 不遮挡前后真实的拒绝信息", async meta => {
  const usage = { choices: [], usage: {}, ...meta }
  const denial = { choices: [], message: "gateway denied sk-private" }
  for (const events of [[usage, denial], [denial, usage]]) {
    await expectRejectedTurn("chat", new Response(sse(events)), { kind: "server", serverMessage: "gateway denied [已隐藏]" })
  }
})

test("兼容空结果仅有用量帧提供数字字符串代码时保留该代码", async () => {
  const usage = { choices: [], usage: {}, code: "0" }
  await expectRejectedTurn("chat", new Response(sse([usage])), { kind: "server", serverMessage: "0" })
})

test.each(protocols)("%s 只有空白分片时仍显示后续拒绝说明，有有效正文时保留开头和段落的空白", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const delta = (text: string) => protocol === "chat" ? { choices: [{ delta: { content: text } }] }
    : { type: "response.output_text.delta", delta: text }
  const fail = { message: "gateway denied sk-private" }
  const terminal = protocol === "chat" ? { choices: [], ...fail } : { ...complete(), ...fail }
  for (const blank of [" ", "\n", "\r\n\t"]) {
    const post = vi.fn(async () => new Response(sse([delta(blank), terminal])))
    await expect(collect(stream(options({ protocol }), post, vi.fn())))
      .rejects.toMatchObject({ kind: "server", status: 200, serverMessage: "gateway denied [已隐藏]" })
    expect(post).toHaveBeenCalledOnce()
    const success = vi.fn(async () => new Response(sse([
      delta(blank), delta("第一段"), delta(blank), delta("第二段"), delta(blank),
      protocol === "chat" ? { choices: [{ finish_reason: "stop" }] } : complete(),
    ])))
    const chunks = await collect(stream(options({ protocol }), success, vi.fn()))
    expect(chunks.map(c => c.text).join("")).toBe([blank, "第一段", blank, "第二段", blank].join(""))
  }
})

test("自带搜索回退只有换行后被明确拒绝时仍按空结果处理，两次原因可见且只续答一次", async () => {
  const post = vi.fn().mockResolvedValueOnce(responses(web))
    .mockResolvedValueOnce(new Response(sse([
      { type: "response.output_text.delta", delta: "\n" },
      { ...complete(), message: "搜索暂不可用 sk-note" },
    ]))).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
  expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*HTTP 200 搜索暂不可用 \[已隐藏\]/)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(3)
})

test("Responses 仅有开头空白分片时，保留最终完成消息中的正文和来源", async () => {
  const post = vi.fn(async () => new Response(sse([
    { type: "response.output_text.delta", delta: "\n" }, complete(cited),
  ])))
  const chunks = await collect(streamResponses(options({ builtinSearch: true, tool: "web_search" }), post))
  expect(chunks.map(c => c.text).join("")).toBe("\n今天晴")
  expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
  expect(post).toHaveBeenCalledOnce()
})

function blankResponse(text: string, streamed: boolean, failed = false) {
  const output: object[] = failed ? [{ ...hostedCall, status: "failed", error: { message: "检索失败 sk-private" } }] : []
  return streamed ? new Response(sse([{ type: "response.output_text.delta", delta: text }, complete(...output)]))
    : responses(...output, { type: "message", content: [{ type: "output_text", text }] })
}

test.each([" ", "\n"])("普通回复只有空白 %j 时保留无内容提示", async blank => {
  for (const streamed of [true, false]) {
    const empty = vi.fn(async () => blankResponse(blank, streamed))
    await expect(collect(streamResponses(options(), empty))).rejects.toThrow(/未返回可显示的内容/)
    expect(empty).toHaveBeenCalledOnce()
  }
})

test.each([" ", "\n"])("只有空白 %j 的回退回复按空结果继续，保留两次失败的原因", async blank => {
  for (const streamed of [true, false]) {
    for (const forced of [true, false]) for (const failed of [true, false]) {
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(blankResponse(blank, streamed, failed))
        .mockResolvedValueOnce(responses(answer))
      const search = vi.fn(async () => Response.json({ message: "独立搜索未开放" }, { status: 404 }))
      const request = options({ requiredTools: forced ? ["web_search"] : [] })
      const chunks = await collect(streamResponses(request, post, search))
      expect(post).toHaveBeenCalledTimes(3)
      expect(search).toHaveBeenCalledOnce()
      const notice = chunks.map(c => c.activity).join("")
      expect(notice).toContain("HTTP 404 独立搜索未开放")
      expect(notice).toContain(failed ? "HTTP 200 检索失败 [已隐藏]" : "无法确认已联网")
      expect(chunks.at(-1)).toEqual({ text: "回答" })
      expect(post.mock.calls[2][0]).not.toHaveProperty("tool_choice")
      expect(post.mock.calls[2][0].tools).not.toContainEqual({ type: "web_search" })
    }
  }
})

test("第三轮回退空白时末轮仍关闭全部工具，空白末轮报错而不发送第五次请求", async () => {
  for (const answered of [true, false]) {
    const post = vi.fn().mockResolvedValueOnce(responses(count)).mockResolvedValueOnce(responses(web))
      .mockResolvedValueOnce(blankResponse("\n", true, true))
      .mockResolvedValueOnce(answered ? responses(answer) : blankResponse(" ", false))
    const run = collect(streamResponses(options(), post, async () => unsupported()))
    if (answered) expect((await run).at(-1)).toEqual({ text: "回答" })
    else await expect(run).rejects.toThrow(/未返回可显示的内容/)
    expect(post).toHaveBeenCalledTimes(4)
    expect(post.mock.calls[3][0]).not.toHaveProperty("tools")
    expect(post.mock.calls[3][0]).not.toHaveProperty("tool_choice")
  }
})

test("Responses 的 output 为 null 时保留明确分类与说明，不恢复已收的函数分片", async () => {
  const start = { type: "response.output_item.added", item: drawCall, output_index: 0 }
  const response = { output: null, code: "context_length_exceeded", message: "Too long sk-dummy" }
  const expected = { kind: "context", serverMessage: "Too long [已隐藏]" }
  for (const events of [[], [start]]) {
    await expectRejectedTurn("responses", new Response(sse([...events, { type: "response.completed", response }])), expected)
  }
})

test("空终态只有成功说明时，两协议仍按已有调用分片正常执行工具", async () => {
  for (const meta of [{ code: "ok", message: "成功" }, { code: 200 }, { message: "成功" }]) {
    const stream = [
      { type: "response.output_item.added", item: count, output_index: 0 },
      { type: "response.completed", response: { ...meta, output: [] } },
    ]
    const post = vi.fn().mockResolvedValueOnce(new Response(sse(stream))).mockResolvedValueOnce(responses(answer))
    const chat = vi.fn().mockResolvedValueOnce(new Response(sse([
      await turn("chat", count).json(), { choices: [], ...meta, usage: { total_tokens: 3 } },
    ]))).mockResolvedValueOnce(turn("chat"))
    for (const result of [
      await collect(streamResponses(options(), post)),
      await collect(streamChatCompletions(options({ protocol: "chat" }), chat, vi.fn())),
    ]) expect(result).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
  }
})

test.each(noAnswer)("兼容接口 HTTP 200 无有效结果时保留 $kind 分类、状态和脱敏说明", async ({ kind, code }) => {
  const message = "请求被拒绝 sk-note"
  const reason = { kind, serverMessage: "请求被拒绝 [已隐藏]" }
  for (const choices of [[], [{ message: { content: "" }, finish_reason: "stop" }], [{ message: { content: "  " } }]]) {
    const payload = { choices, code, message }
    await expectRejectedTurn("chat", Response.json(payload), reason)
    const tail = { choices: [], usage: { total_tokens: 3 } }
    await expectRejectedTurn("chat", new Response(sse([payload, tail])), reason)
  }
})

test("含状态说明的空帧前后仍有正文，保留兼容用量帧、自带搜索来源和已生成的结果", async () => {
  for (const code of ["ok", 200, "200"]) {
    const meta = { code, message: "成功" }
    const usage = { ...meta, choices: [], usage: { total_tokens: 5 } }
    const chat = vi.fn(async () => new Response(sse([
      usage, { ...meta, choices: [{ delta: { content: "完整文字" }, finish_reason: "stop" }] }, usage,
    ])))
    expect(await collect(streamChatCompletions(options({ protocol: "chat" }), chat, vi.fn()))).toEqual([{ text: "完整文字" }])
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      citationEvent, { type: "response.output_text.delta", delta: "已有答案" },
      { type: "response.completed", ...meta, response: { ...meta, output: [] } },
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    expect(post).toHaveBeenCalledTimes(2)
    expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
    expect(chunks).toContainEqual({ text: "已有答案" })
    expect(chunks.filter(c => c.activity)).toHaveLength(0)
  }
})

test.each(["responses", "chat"] as const)("%s 搜索、生图和改图的异常响应不泄漏令牌或 JSON 解析片段", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const image = "data:image/png;base64,YQ=="
  const input = options({ protocol, editableImages: [{ role: "user", image }] })
  for (const call of [
    searchCall,
    { ...count, name: "generate_image", arguments: '{"prompt":"落日"}' },
    { ...count, name: "edit_image", arguments: '{"prompt":"落日","image_id":"img1"}' },
  ]) {
    for (const status of [200, 500]) {
      const post = vi.fn().mockResolvedValueOnce(turn(protocol, call)).mockResolvedValueOnce(turn(protocol))
      const endpoint = vi.fn(async () => status === 200
        ? new Response("sk-fake-secret", { headers: { "content-type": "application/json" } })
        : Response.json({ error: { message: "拒绝 SK-fake-secret" } }, { status }))
      const chunks = await collect(stream(input, post, endpoint, { generate: endpoint, edit: endpoint }))
      expect(endpoint).toHaveBeenCalledOnce()
      const message = "HTTP " + status + (status === 200 ? " 无法解析服务返回的数据。" : " 拒绝 [已隐藏]")
      const body = JSON.stringify(post.mock.calls[1][0])
      expect(JSON.stringify(chunks) + body).not.toMatch(/sk-fake|fake-secret|Unexpected token/i)
      expect(chunks.map(chunk => chunk.activity).join("")).toContain(message)
      expect(body).toContain(message)
      expect(chunks.at(-1)).toEqual({ text: "回答" })
    }
  }
})

test("独立搜索回退后原生请求抛出网络异常时保留两次失败原因，其他请求不吞异常", async () => {
  const error = new TypeError("Failed to fetch")
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockRejectedValueOnce(error).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
  expect(chunks.map(chunk => chunk.activity).join("")).toMatch(/HTTP 500 channel does not support.*自带搜索.*网络连接中断/)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(3)
  const direct = vi.fn().mockRejectedValueOnce(error)
  await expect(collect(streamResponses(options(), direct))).rejects.toBe(error)
  expect(direct).toHaveBeenCalledOnce()
})

test.each([true, false])("自带搜索保留已结束消息和正文片段中的来源，最终输出缺失时仍可确认（回退 %s）", async fallback => {
  for (const event of [
    { type: "response.output_item.done", item: cited },
    { type: "response.content_part.done", part: cited.content[0] },
  ]) {
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(new Response(sse([
      { type: "response.output_text.delta", delta: "今天晴" }, event, complete(answer),
    ])))
    const chunks = await collect(streamResponses(options({ builtinSearch: !fallback, tool: "web_search" }), post, async () => unsupported()))
    expect(chunks.filter(delta => delta.source)).toEqual([{ source: { url: annotation.url, title: annotation.title } }])
    expect(chunks.filter(delta => delta.activity)).toHaveLength(0)
  }
})

const failedHosted = { ...hostedCall, status: "failed", error: { message: "自带渠道拒绝 sk-fake-text" } }

const startedSearch = { type: "response.web_search_call.in_progress", item_id: "ws", output_index: 0 }
const rejectedSearch = { type: "response.web_search_call.failed", error: { message: "检索失败 sk-hidden (request id: dropMe)" } }

const hostedStart = { type: "response.output_item.added", item: { ...hostedCall, status: "in_progress" }, output_index: 0 }
const hostedDenial = { message: "自带检索被拒 sk-dummy (request id: secret)" }
const phases = ["failed", "incomplete", "cancelled", "canceled", "error"]
const responseCodes = ["200", 200, "ok", "info", "success"]

test.each([true, false])("检索拒绝先于类型到达时保留双因及回答，不重复请求（必用 %s）", async forced => {
  const failure = { type: "response.output_item.failed", item_id: hostedCall.id, ...hostedDenial }
  const item = { id: hostedCall.id, status: "failed", ...hostedDenial }
  const failed = [
    [failure], [{ type: failure.type, output_index: 0, ...hostedDenial }],
    [{ type: "response.output_item.done", item }],
    [{ ...failure, status: "failed" }], [{ ...failure, success: false }],
    [{ ...failure, error: hostedDenial }, hostedStart],
  ]
  const run = async (events: object[]) => {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse(events)))
      .mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options({ tool: forced ? "web_search" : undefined }), post, async () => unsupported()))
    expect(post.mock.calls[1][0].tool_choice).toEqual(forced ? { type: "web_search" } : undefined)
    expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls)).not.toMatch(/sk-dummy|secret|request id/)
    return { post, chunks, notice: chunks.map(c => c.activity).join("") }
  }
  const both = /HTTP 500 channel does not support.*自带搜索：HTTP 200 自带检索被拒 \[已隐藏\]/
  for (const events of failed) {
    const { post, chunks, notice } = await run([...events, complete(hostedCall, answer)])
    expect(post).toHaveBeenCalledTimes(2)
    expect(notice).toMatch(both)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
  }
  const other = { ...hostedCall, id: "other" }
  for (const [events, message] of [
    [[failure, complete(other, answer)], answer], [[failure, complete(hostedCall, other, answer)], answer],
    [[failure, complete(hostedCall, cited)], cited], [[complete(hostedCall, answer)], answer],
  ] as const) {
    const { post, chunks, notice } = await run([...events])
    expect(post).toHaveBeenCalledTimes(2)
    expect(notice).toBe("")
    expect(chunks.filter(c => c.text)).toEqual([{ text: message.content[0].text }])
    if (message === cited) expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
  }
  const { post, chunks, notice } = await run([failure, complete(hostedCall)])
  expect(post).toHaveBeenCalledTimes(3)
  expect(post.mock.calls[2][0].tools).not.toContainEqual({ type: "web_search" })
  expect(notice).toMatch(both)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  await expect(run([{ ...failure, response: { error: quotaDetail } }, complete(hostedCall, answer)])).rejects.toMatchObject(quotaReason)
})

test.each(responseCodes)("两协议限额码和原文同层时优先于其他 error 内的 %j 用量说明", async code => {
  const usage = { error: { code, message: "usage: 25 tokens" } }
  for (const denial of [quotaDetail, { error: quotaDetail }]) {
    for (const [outer, inner] of [[usage, denial], [denial, usage]]) {
      const response = { type: "response.failed", response: { status: "failed", ...inner }, ...outer }
      const chat = { choices: [inner], ...outer }
      await expectRejectedTurn("responses", new Response(sse([response])), quotaReason)
      await expectRejectedTurn("chat", new Response(sse([chat])), quotaReason)
    }
  }
})

test.each(responseCodes)("自带搜索元数据代码 %j 和普通说明并列时保留具体拒绝", async code => {
  const stale = { status: "failed", code, message: "系统用量" }
  for (const [outer, inner] of [[stale, hostedDenial], [hostedDenial, stale]]) {
    const event = { type: rejectedSearch.type, ...outer, item: { ...hostedCall, ...inner } }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      event, complete(hostedCall, answer),
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toContain("自带搜索：HTTP 200 自带检索被拒 [已隐藏]")
    expect(notice).not.toMatch(/系统用量|sk-dummy|request id/)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test.each(responseCodes)("独立搜索明确拒绝且代码为 %j 时依说明切换，保留必用要求和来源", async code => {
  const reason = { code, message: "channel does not support /v1/alpha/search sk-private" }
  for (const payload of [{ success: false, ...reason }, { error: reason }]) {
    const onSearchMode = vi.fn()
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(cited))
    const search = vi.fn(async () => Response.json(payload))
    const chunks = await collect(streamResponses(options({ tool: "web_search", onSearchMode }), post, search))
    expect(onSearchMode).toHaveBeenCalledExactlyOnceWith("builtin")
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0].tool_choice).toEqual({ type: "web_search" })
    expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
    expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls)).not.toContain("sk-private")
  }
})

const unavailable = "channel does not support /v1/alpha/search"
test.each(responseCodes.flatMap(code => [
  { code, message: "search failed", detail: unavailable, fallback: true },
  { code, message: unavailable, detail: "parameter recency not supported", fallback: false },
]))("独立搜索按同一对象内的具体 error 决定是否记住切换（$code，切换 $fallback）",
  async ({ code, message, detail, fallback }) => {
    const payload = { message, error: { code, message: detail + " sk-private (request id: hidden)" } }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(fallback ? cited : answer))
    const onSearchMode = vi.fn()
    const search = vi.fn(async () => Response.json(payload))
    const chunks = await collect(streamResponses(options({ tool: "web_search", onSearchMode }), post, search))
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    const next = post.mock.calls[1][0]
    if (fallback) {
      expect(onSearchMode).toHaveBeenCalledExactlyOnceWith("builtin")
      expect(next.tool_choice).toEqual({ type: "web_search" })
      expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
    } else {
      expect(onSearchMode).not.toHaveBeenCalled()
      expect(next.tools).not.toContainEqual({ type: "web_search" })
      expect(chunks.map(c => c.activity).join("")).toContain("HTTP 200 " + detail + " [已隐藏]")
      expect(JSON.stringify(next.input)).toContain(detail + " [已隐藏]")
    }
    expect(JSON.stringify(chunks) + JSON.stringify(next)).not.toMatch(/sk-private|request id|hidden/)
  })

test.each(responseCodes)("代码 %j 不遮挡检索失败、授权及跨层限额的具体说明", async code => {
  const reason = { code, message: "未获授权 sk-private" }
  const credit = { error: { code: quotaDetail.code }, code, message: "credit exhausted sk-private" }
  for (const [denial, expected, kind] of [
    [{ success: false, ...reason }, "未获授权 [已隐藏]", "server"],
    [{ error: reason }, "未获授权 [已隐藏]", "server"],
    [{ error: reason, message: "检索出错" }, "未获授权 [已隐藏]", "server"],
    [credit, "credit exhausted [已隐藏]", "quota"],
  ] as const) {
    await expect(readSearch(Response.json({ ...denial, output: "旧结果" })))
      .rejects.toMatchObject({ status: 200, kind, serverMessage: expected })
    for (const [outer, inner] of [[denial, metadata[0]], [metadata[1], denial]]) {
      const event = { type: rejectedSearch.type, ...outer, item: { ...hostedCall, ...inner } }
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
        event, complete(hostedCall, answer),
      ])))
      const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
      const notice = chunks.map(c => c.activity).join("")
      expect(notice).toContain("自带搜索：HTTP 200")
      expect(notice).toContain(expected)
      expect(notice).not.toMatch(/成功|计费用量|sk-private/)
      expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
      expect(post).toHaveBeenCalledTimes(2)
    }
  }
})

test.each(metadata)("自带搜索拒绝时优先保留真实说明，排除另一层的 $code 旧元数据", async meta => {
  const denied = { status: "failed", ...hostedDenial }
  const stale = { status: "in_progress", ...meta }
  for (const [event, item] of [
    [denied, stale], [stale, denied], [denied, { ...stale, message: "此前状态" }],
    [{ ...denied, message: "外层简述" }, { error: hostedDenial }], [{ error: hostedDenial }, stale],
  ]) {
    const failure = { type: rejectedSearch.type, ...event, item: { ...hostedCall, ...item } }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      failure, complete(hostedCall, answer),
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/HTTP 500 channel does not support.*自带搜索：HTTP 200 自带检索被拒 \[已隐藏\]/)
    expect(notice).not.toMatch(/sk-dummy|secret|request id|外层简述|此前状态|成功|计费用量/)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test.each(metadata)("失败搜索仅带 $code 旧元数据时不把成功说明当成拒绝原因", async meta => {
  const failure = { type: rejectedSearch.type, item: { ...hostedCall, ...meta } }
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
    failure, complete(answer),
  ])))
  const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
  expect(chunks.map(c => c.activity).join("")).toContain("自带搜索：HTTP 200 搜索失败，无法确认已联网。")
  await expect(readSearch(Response.json({ status: "failed", ...meta, output: "旧结果" })))
    .rejects.toMatchObject({ kind: "server", status: 200, serverMessage: undefined })
  await expect(readSearch(Response.json({ ...meta, error: { message: "未获授权 sk-secret" } })))
    .rejects.toMatchObject({ kind: "server", status: 200, serverMessage: "未获授权 [已隐藏]" })
})

test.each([
  ...limits.flatMap(({ code, detail, reason }) => [
    { name: code, response: detail, reason }, { name: "error " + code, response: { error: detail }, reason },
  ]),
  ...["incomplete", "cancelled", "canceled"].map(status => ({
    name: status, response: { status, message: "对话已中断 sk-dummy" },
    reason: { kind: "server", serverMessage: "对话已中断 [已隐藏]" },
  })),
])("检索失败与整轮 $name 同帧时同时保留三项说明，禁止执行旧生图和重复对话", async ({ response, reason }) => {
  for (const type of [rejectedSearch.type, "response.output_item.failed"]) {
    const failure = { type, item_id: hostedCall.id, ...hostedDenial, response }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      hostedStart, failure, complete(hostedCall, drawCall),
    ]))).mockResolvedValueOnce(responses(answer))
    const images = { generate: vi.fn(), edit: vi.fn() }
    const chunks: ChatDelta[] = []
    await expect(async () => {
      for await (const chunk of streamResponses(options(), post, async () => unsupported(), images)) chunks.push(chunk)
    }).rejects.toMatchObject({ ...reason, status: 200 })
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/HTTP 500 channel does not support.*自带搜索：HTTP 200 自带检索被拒 \[已隐藏\]/)
    expect(notice).not.toMatch(/sk-dummy|secret|request id/)
    expect(images.generate).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test.each(phases)("仅有索引的自带搜索可在 %s 事件补编号，位置相同的已知其他编号不受影响", async phase => {
  for (const id of [undefined, hostedCall.id, "another"]) {
    const start = { ...hostedStart, item: { ...hostedStart.item, id } }
    const event = { type: "response.output_item." + phase, output_index: 0, item_id: hostedCall.id, ...hostedDenial }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      start, event, complete({ ...hostedCall, id: id ?? hostedCall.id }, answer),
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    const notice = chunks.map(c => c.activity).join("")
    if (id === "another") expect(notice).toBe("")
    else expect(notice).toMatch(/HTTP 500 channel does not support.*自带搜索：HTTP 200 自带检索被拒 \[已隐藏\]/)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test("不同编号的明确完成事件优先于旧进度，同编号的失败仍不可覆盖", async () => {
  for (const item_id of [hostedCall.id, "another"]) {
    const event = { type: "response.web_search_call.completed", item_id, status: "in_progress" }
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      { ...rejectedSearch, item_id: hostedCall.id }, event, complete(answer),
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    const notice = chunks.map(c => c.activity).join("")
    if (item_id === "another") expect(notice).toBe("")
    else expect(notice).toMatch(/HTTP 500 channel does not support.*HTTP 200 检索失败 \[已隐藏\]/)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test.each(phases)("自带搜索 %s 事件优先于同一项旧进度及完成状态，保留两次失败和原回答", async phase => {
  for (const status of ["in_progress", "completed"]) {
    const item = { ...hostedCall, status }
    for (const event of [
      { type: "response.web_search_call." + phase, item_id: item.id, status },
      { type: "response.web_search_call." + phase, item },
      { type: "response.output_item." + phase, item },
      { type: "response.output_item." + phase, item_id: item.id, status },
      { type: "response.output_item." + phase, output_index: 0, status },
    ]) {
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
        hostedStart, { ...event, ...hostedDenial }, complete(hostedCall, answer),
      ])))
      const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
      expect(post).toHaveBeenCalledTimes(2)
      expect(post.mock.calls[1][0].tool_choice).toEqual({ type: "web_search" })
      expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*自带搜索：HTTP 200 自带检索被拒 \[已隐藏\]/)
      expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
      expect(JSON.stringify(chunks)).not.toMatch(/sk-dummy|secret|request id/)
    }
  }
})

test.each(["item_id", "output_index"])("仅靠 %s 关联的搜索失败没有正文时关闭搜索续答，其他调用的错误不能当成搜索", async key => {
  const ref = key === "item_id" ? { item_id: hostedCall.id } : { output_index: 0 }
  const event = { type: "response.output_item.failed", ...ref, ...hostedDenial }
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
    hostedStart, event, complete(),
  ]))).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
  expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*HTTP 200 自带检索被拒 \[已隐藏\]/)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(3)
  const last = post.mock.calls[2][0]
  expect(last.tools).not.toContainEqual({ type: "web_search" })
  expect(JSON.stringify(last.input)).not.toMatch(/sk-dummy|secret|request id|web_search_call/)

  const draw = { ...drawCall, id: "other" }
  const failed = { ...event, ...key === "item_id" ? { item_id: draw.id } : { output_index: 1 } }
  const separate = vi.fn(async () => new Response(sse([
    hostedStart, { type: "response.output_item.added", item: draw, output_index: 1 },
    failed, complete(hostedCall, draw),
  ])))
  const generate = vi.fn()
  await expect(collect(streamResponses(options({ builtinSearch: true }), separate, vi.fn(), { generate, edit: vi.fn() })))
    .rejects.toMatchObject({ kind: "server", status: 200, serverMessage: "自带检索被拒 [已隐藏] (request id: secret)" })
  expect(generate).not.toHaveBeenCalled()
  expect(separate).toHaveBeenCalledOnce()
})

test("搜索项开始时只给编号，失败事件可按其实际输出位置识别", async () => {
  for (const leading of [[], [{ type: "response.output_item.added", item: { type: "reasoning", id: "r1" } }]]) {
    const events = [
      ...leading, { type: "response.output_item.added", item: hostedStart.item },
      { type: "response.output_item.failed", output_index: leading.length, ...hostedDenial },
      complete(...leading.map(event => event.item), hostedCall, answer),
    ]
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse(events)))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*HTTP 200 自带检索被拒 \[已隐藏\]/)
    expect(chunks.filter(c => c.text)).toEqual([{ text: "回答" }])
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test("搜索失败后其他编号成功或有效来源仍可证明联网，工具续答不含检索诊断", async () => {
  const failure = { type: "response.output_item.error", item_id: hostedCall.id, status: "completed", ...hostedDenial }
  const other = { ...hostedCall, id: "good", code: "info", message: "内部诊断 sk-other", success: true }
  for (const evidence of [other, cited]) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      hostedStart, failure, complete(hostedCall, evidence, count),
    ]))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
    const input = post.mock.calls[2][0].input
    expect(chunks.map(c => c.activity).join("")).not.toContain("联网搜索不可用")
    if (evidence === cited) expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
    expect(input.filter((i: { type: string }) => i.type === "web_search_call"))
      .toEqual(evidence === other ? [{ type: "web_search_call", status: "completed" }] : [])
    expect(JSON.stringify(input) + JSON.stringify(chunks)).not.toMatch(/sk-other|sk-dummy|内部诊断|secret/)
    expect(input.at(-1)).toMatchObject({ type: "function_call_output", call_id: count.call_id })
  }
})

test.each(limits)("平铺限额 $code 优先于自带搜索的旧完成标记，正常附加说明仍可确认联网", async ({ detail, reason }) => {
  for (const info of [detail, ...metadata]) {
    const item = { ...hostedCall, ...info }
    for (const events of [
      [{ type: "response.web_search_call.completed", item_id: hostedCall.id, ...info }, complete(answer)],
      [{ type: "response.output_item.done", item }, complete(hostedCall, answer)],
      [complete(item, answer)],
    ]) {
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse(events)))
      const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
      const notice = chunks.map(c => c.activity).join("")
      if (info === detail) {
        expect(notice).toMatch(/HTTP 500 channel does not support.*自带搜索：HTTP 200/)
        expect(notice).toContain(reason.serverMessage)
      } else expect(notice).toBe("")
      expect(chunks).toContainEqual({ text: "回答" })
      expect(post).toHaveBeenCalledTimes(2)
    }
  }
})

test.each(limits)("独立搜索返回 $code 和旧结果时两协议只使用脱敏失败原因", async ({ detail, reason }) => {
  for (const protocol of protocols) {
    const stream = protocol === "chat" ? streamChatCompletions : streamResponses
    const post = vi.fn().mockResolvedValueOnce(turn(protocol, searchCall)).mockResolvedValueOnce(turn(protocol))
    const search = vi.fn(async () => Response.json({ ...detail, output: "已失效的搜索结果", results: [annotation] }))
    const onSearchMode = vi.fn()
    const chunks = await collect(stream(options({ protocol, onSearchMode }), post, search))
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toContain("HTTP 200")
    expect(notice).toContain(reason.serverMessage)
    expect(chunks.filter(c => c.source)).toHaveLength(0)
    const body = JSON.stringify(post.mock.calls[1][0])
    expect(body).toContain(reason.serverMessage)
    expect(body + JSON.stringify(chunks)).not.toMatch(/已失效的搜索结果|sk-fake/)
    expect(search).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(onSearchMode).not.toHaveBeenCalled()
  }
})

test("独立搜索的正常结果中允许出现限额字样和作为引用内容的完整 P5 句子", async () => {
  const output = "context_length_exceeded insufficient_user_quota " + p5Message
  const payload = { ...metadata[0], output, results: [{ ...annotation, snippet: p5Message, code: quotaDetail.code }] }
  expect(await readSearch(Response.json(payload))).toEqual({
    output, sources: [{ title: annotation.title, url: annotation.url }],
  })
})

test.each([true, false].flatMap(fallback => [true, false].map(before => ({ fallback, before }))))(
  "自带搜索子事件的失败不终止正文或重试（回退 $fallback，已有正文 $before）", async ({ fallback, before }) => {
    const { message } = rejectedSearch.error
    for (const failure of [{ error: { message } }, { status: "failed", message }, { success: false, message }]) {
      const delta = { type: "response.output_text.delta", delta: "后半句" }
      const post = vi.fn()
      if (fallback) post.mockResolvedValueOnce(responses(web))
      post.mockResolvedValueOnce(new Response(sse([
        ...before ? [{ ...delta, delta: "前半句" }] : [],
        { type: rejectedSearch.type, item_id: "w1", ...failure },
        delta, complete(answer),
      ]))).mockResolvedValueOnce(responses(answer))
      const chunks: ChatDelta[] = []
      const run = async () => {
        const request = options({ tool: "web_search", builtinSearch: !fallback })
        for await (const chunk of streamResponses(request, post, async () => unsupported())) chunks.push(chunk)
      }
      if (fallback) {
        await run()
        expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 500 channel does not support.*自带搜索.*HTTP 200 检索失败 \[已隐藏\]/)
      } else await expect(run()).rejects.toMatchObject({ message: "自带搜索失败：HTTP 200 检索失败 [已隐藏]", status: 200 })
      expect(chunks.map(c => c.text).join("")).toBe(before ? "前半句后半句" : "后半句")
      expect(post).toHaveBeenCalledTimes(fallback ? 2 : 1)
      expect(JSON.stringify(chunks)).not.toMatch(/sk-hidden|request id|dropMe/)
    }
  })

test.each(["EOF", "未完成", "对话拒绝"])("已获得安全来源或另一编号的完成事件时，%s 只报告对话中断，不重发", async mode => {
  for (const evidence of [citationEvent, { type: "response.web_search_call.completed", item_id: "ok" }]) {
    for (const partial of [true, false]) {
      const events: object[] = [rejectedSearch, evidence]
      if (partial) events.push({ type: "response.output_text.delta", delta: "部分正文" })
      if (mode === "未完成") events.push({ type: "response.incomplete" })
      if (mode === "对话拒绝") events.push({ type: "response.failed", response: { error: { message: "拒绝对话" } } })
      const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse(events)))
        .mockResolvedValueOnce(responses(answer))
      const chunks: ChatDelta[] = []
      await expect(async () => {
        for await (const chunk of streamResponses(options({ tool: "web_search" }), post, async () => unsupported())) chunks.push(chunk)
      }).rejects.toThrow(mode === "EOF" ? /未完整返回/ : mode === "未完成" ? /回复未完成/ : /拒绝对话/)
      if (partial) expect(chunks).toContainEqual({ text: "部分正文" })
      if (evidence === citationEvent) expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
      expect(chunks.filter(c => c.activity)).toEqual([])
      expect(post).toHaveBeenCalledTimes(2)
    }
  }
})

test.each([true, false])("自带检索和整轮对话先后拒绝，无正文时分别显示不同的原因后续答（相同 %s）", async same => {
  const message = same ? "检索失败 sk-other" : "拒绝对话 sk-other (request id: private)"
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
    rejectedSearch, { type: "response.failed", response: { error: { message } } },
  ]))).mockResolvedValueOnce(responses(answer))
  const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
  const notice = chunks.map(c => c.activity).join("")
  expect(notice).toContain("HTTP 500 channel does not support")
  expect(notice.match(/HTTP 200 检索失败 \[已隐藏\]/g)).toHaveLength(1)
  if (!same) expect(notice.match(/HTTP 200 拒绝对话 \[已隐藏\]/g)).toHaveLength(1)
  expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls[2][0])).not.toMatch(/sk-hidden|sk-other|request id|dropMe|private/)
  expect(chunks.at(-1)).toEqual({ text: "回答" })
  expect(post).toHaveBeenCalledTimes(3)
})

test("无编号搜索失败时不回放失配的进度项，保留其他完成项与本机函数结果", async () => {
  for (const completed of [true, false]) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      { type: "response.output_item.added", output_index: 0, item: { type: "web_search_call", id: "ws", status: "in_progress" } },
      rejectedSearch,
      { type: "response.output_item.done", output_index: 1, item: count },
      ...completed ? [{ type: "response.output_item.done", output_index: 2, item: hostedCall }] : [],
      complete(),
    ]))).mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options(), post, async () => unsupported()))
    const input = post.mock.calls[2][0].input
    expect(JSON.stringify(input)).not.toMatch(/in_progress|sk-hidden|request id|dropMe/)
    if (completed) expect(input).toContainEqual({ type: "web_search_call", status: "completed" })
    else expect(chunks.map(c => c.activity).join("")).toContain("HTTP 200 检索失败 [已隐藏]")
    expect(input).toContainEqual({ type: "function_call_output", call_id: "c", output: "共 3 个字符，去除空白后 2 个字符" })
    expect(post).toHaveBeenCalledTimes(3)
  }
})

test.each([["context_length_exceeded", "context"], ["insufficient_user_quota", "quota"]])(
  "response.failed 事件根与 response 的 %s 和说明分开时，各层错误仍可合并且不续答", async (code, kind) => {
    const message = "输入被拒绝 sk-dummy"
    for (const outer of [{ code }, { error: { code } }, { message }, { error: { message } }]) {
      const hasCode = outer.code || outer.error?.code
      for (const inner of hasCode ? [{ message }, { error: { message } }] : [{ code }, { error: { code } }]) {
        for (const fallback of [true, false]) {
          const event = { type: "response.failed", ...outer, response: { status: "failed", ...inner } }
          const post = vi.fn()
          if (fallback) post.mockResolvedValueOnce(responses(web))
          post.mockResolvedValueOnce(new Response(sse([event]))).mockResolvedValueOnce(responses(answer))
          await expect(collect(streamResponses(options(), post, async () => unsupported()))).rejects.toMatchObject({
            status: 200, kind, serverMessage: "输入被拒绝 [已隐藏]",
          })
          expect(post).toHaveBeenCalledTimes(fallback ? 2 : 1)
        }
      }
    }
  },
)

test.each([true, false])("自带搜索失败且函数调用未完整返回，保留两类原因和已输出内容，禁止执行（回退 %s）", async fallback => {
  for (const terminal of [true, false]) {
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    const failed = { ...failedHosted, error: rejectedSearch.error }
    post.mockResolvedValueOnce(new Response(sse([
      { type: "response.output_text.delta", delta: "部分正文" },
      ...terminal ? [] : [rejectedSearch],
      complete(...terminal ? [failed] : [], { ...drawCall, status: "incomplete" }),
    ])))
    const chunks: ChatDelta[] = []
    const images = { generate: vi.fn(), edit: vi.fn() }
    await expect(async () => {
      const request = options({ builtinSearch: !fallback, tool: "web_search" })
      for await (const chunk of streamResponses(request, post, async () => unsupported(), images)) chunks.push(chunk)
    }).rejects.toThrow(/工具调用未完整返回/)
    expect(images.generate).not.toHaveBeenCalled()
    expect(chunks).toContainEqual({ text: "部分正文" })
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/自带搜索.*HTTP 200 检索失败 \[已隐藏\]/)
    expect(notice.includes("HTTP 500 channel does not support")).toBe(fallback)
    expect(post).toHaveBeenCalledTimes(fallback ? 2 : 1)
  }
})

test("无编号失败覆盖未完成的带编号搜索进度，仍认可另一项完成记录或安全来源", async () => {
  for (const evidence of [[], [citationEvent], [{ type: "response.web_search_call.completed", item_id: "ok" }]]) {
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(new Response(sse([
      startedSearch, rejectedSearch, ...evidence, complete(answer),
    ])))
    const chunks = await collect(streamResponses(options({ tool: "web_search" }), post, async () => unsupported()))
    const notice = chunks.map(c => c.activity).join("")
    if (evidence.length) expect(notice).toBe("")
    else expect(notice).toMatch(/HTTP 500 channel does not support.*自带搜索.*HTTP 200 检索失败 \[已隐藏\]/)
    expect(JSON.stringify(chunks)).not.toMatch(/sk-hidden|dropMe/)
    expect(chunks).toContainEqual({ text: "回答" })
    expect(post).toHaveBeenCalledTimes(2)
  }
})

function brokenStream(events: object[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const text = events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("")
      controller.enqueue(new TextEncoder().encode(text))
    },
    pull(controller) { controller.error(new TypeError("stream failed")) },
  })
}

test.each(["EOF", "未完成", "断线", "正文后拒绝"])("自带搜索已明确失败后遇到%s，保留失败说明和已收正文，仍报告中断", async mode => {
  for (const fallback of [true, false]) for (const hasId of [true, false]) {
    const events: object[] = [startedSearch, hasId ? { ...rejectedSearch, item_id: "ws" } : rejectedSearch,
      { type: "response.output_text.delta", delta: "部分正文" }]
    if (mode === "未完成") events.push({ type: "response.incomplete" })
    if (mode === "正文后拒绝") events.push(refused)
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(new Response(mode === "断线" ? brokenStream(events) : sse(events)))
    const chunks: ChatDelta[] = []
    const request = options({ tool: "web_search", builtinSearch: !fallback })
    await expect(async () => {
      for await (const chunk of streamResponses(request, post, async () => unsupported())) chunks.push(chunk)
    }).rejects.toThrow(mode === "断线" ? /网络连接中断/ : mode === "正文后拒绝" ? /渠道拒绝 \[已隐藏\]/ : /未完整返回|回复未完成/)
    expect(chunks).toContainEqual({ text: "部分正文" })
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/自带搜索.*HTTP 200 检索失败 \[已隐藏\]/)
    expect(notice.includes("HTTP 500 channel does not support")).toBe(fallback)
    expect(JSON.stringify(chunks)).not.toMatch(/sk-hidden|dropMe|sk-dummy/)
    expect(post).toHaveBeenCalledTimes(fallback ? 2 : 1)
  }
})

test.each(["失败事件", "完成项", "最终输出"])("自带搜索%s保留平铺说明和错误码，去掉密钥与请求编号", async mode => {
  for (const fallback of [false, true]) for (const nested of [false, true]) {
    const info = { message: "渠道禁用了工具 sk-hidden (request id: dropMe)", ...(nested ? { error: { code: "disabled" } } : { code: "disabled" }) }
    const item = { ...hostedCall, status: "failed", ...info }
    const events = mode === "失败事件" ? [{ type: "response.web_search_call.failed", item_id: "w1", ...info }, complete(answer)]
      : mode === "完成项" ? [{ type: "response.output_item.done", item }, complete(answer)] : [complete(item, answer)]
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(new Response(sse(events)))
    const request = options({ builtinSearch: !fallback, tool: "web_search" })
    const run = collect(streamResponses(request, post, async () => unsupported()))
    const detail = "HTTP 200 渠道禁用了工具 [已隐藏]"
    if (fallback) {
      const notice = (await run).map(c => c.activity).join("")
      expect(notice).toContain("HTTP 500 channel does not support")
      expect(notice).toContain(detail)
      expect(notice).not.toMatch(/sk-hidden|dropMe|request id/)
    } else await expect(run).rejects.toMatchObject({ kind: "server", status: 200, message: "自带搜索失败：" + detail })
  }
})

test.each(["local", "image_generation"] as const)("独立搜索先成功后不受支持，未提供自带搜索的必用 %s 轮次报错不得重放", async tool => {
  for (const status of [400, 429, 503]) for (const code of [404, 500]) {
    const search = vi.fn().mockResolvedValueOnce(Response.json({ output: "结果", results: [annotation] }))
      .mockResolvedValueOnce(code === 404 ? Response.json({ message: "未开放" }, { status: code }) : unsupported())
    const post = vi.fn().mockResolvedValueOnce(responses(web, { ...web, call_id: "s2" }))
      .mockResolvedValueOnce(Response.json({ error: { message: "工具轮被拒绝 sk-dummy" } }, { status }))
      .mockResolvedValueOnce(responses(tool === "local" ? count : drawCall)).mockResolvedValueOnce(responses(answer))
    const chunks: ChatDelta[] = []
    const images = { generate: vi.fn(), edit: vi.fn() }
    await expect(async () => {
      const request = options({ requiredTools: ["web_search", tool] })
      for await (const chunk of streamResponses(request, post, search, images)) chunks.push(chunk)
    }).rejects.toMatchObject({ status, serverMessage: "工具轮被拒绝 [已隐藏]" })
    expect(search).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0].tools).not.toContainEqual({ type: "web_search" })
    expect(images.generate).not.toHaveBeenCalled()
    expect(chunks).toContainEqual({ source: { title: annotation.title, url: annotation.url } })
    expect(chunks.map(c => c.activity).join("")).not.toContain("自带搜索")
  }
})

test.each([true, false])("不同编号的失败项不能抹去成功的自带搜索记录（回退 %s）", async fallback => {
  const success = { ...hostedCall, id: "ws_2" }
  for (const items of [[failedHosted, success], [success, failedHosted]]) {
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(responses(...items, answer))
    const chunks = await collect(streamResponses(options({ builtinSearch: !fallback, tool: "web_search" }), post, async () => unsupported()))
    expect(chunks.filter(delta => delta.activity)).toHaveLength(0)
    expect(chunks).toContainEqual({ text: "回答" })
  }
})

test.each([true, false])("自带搜索明确失败时保留脱敏说明（必用 %s）", async forced => {
  for (const fallback of [true, false]) {
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(responses(failedHosted, answer))
    const chunks: ChatDelta[] = []
    const run = async () => {
      const input = options({ builtinSearch: !fallback, requiredTools: forced ? ["web_search"] : [] })
      for await (const chunk of streamResponses(input, post, async () => unsupported())) chunks.push(chunk)
    }
    if (forced && !fallback) await expect(run()).rejects.toThrow(/搜索失败.*自带渠道拒绝 \[已隐藏\]/)
    else {
      await run()
      const notice = chunks.map(chunk => chunk.activity).join("")
      expect(notice).toMatch(/自带搜索.*HTTP 200.*自带渠道拒绝 \[已隐藏\]/)
      if (fallback) expect(notice).toContain("HTTP 500 channel does not support")
    }
    expect(chunks).toContainEqual({ text: "回答" })
    expect(JSON.stringify(chunks)).not.toContain("sk-fake")
    expect(post).toHaveBeenCalledTimes(fallback ? 2 : 1)
  }
})

test.each(["local", "image_generation"] as const)("指定联网和 %s 时自带搜索结束后继续完成剩余要求，回放正文与来源", async required => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  const draw = { ...count, call_id: "draw", name: "generate_image", arguments: '{"prompt":"画晴天"}' }
  for (const scenario of ["直接", "回退", "流式回退", "无引用回退"]) {
    const post = vi.fn()
    const builtinSearch = scenario === "直接"
    const missing = scenario === "无引用回退"
    if (!builtinSearch) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(scenario === "流式回退" ? new Response(sse([
      { type: "response.output_text.delta", delta: "今天" }, citationEvent,
      { type: "response.output_text.delta", delta: "晴" }, complete(),
    ])) : responses(missing ? answer : cited))
      .mockResolvedValueOnce(responses(required === "local" ? count : draw)).mockResolvedValueOnce(responses(answer))
    const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
    const request = options({ builtinSearch, requiredTools: ["web_search", required] })
    const sent: string[] = []
    const result = await collect(streamResponses(request, body => {
      sent.push(JSON.stringify(body))
      return post(body)
    }, async () => unsupported(), { generate, edit: vi.fn() }))
    expect(post).toHaveBeenCalledTimes(builtinSearch ? 3 : 4)
    expect(post.mock.calls.at(-3)![0]).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: { type: "web_search" } })
    const next = JSON.parse(sent.at(-2)!)
    expect(next.tool_choice).toBe("required")
    expect(next.tools.map((tool: { name: string }) => tool.name))
      .toEqual(required === "local" ? ["calculate", "count_text"] : ["generate_image"])
    expect(JSON.stringify(next.input)).toContain(missing ? "回答" : "今天晴")
    expect(next.input.at(-1)).toMatchObject({
      role: "assistant", type: "message", content: [{ type: "output_text", text: missing ? "回答" : "今天晴" }],
    })
    if (missing) expect(result.map(item => item.activity).join("")).toMatch(/HTTP 500.*自带搜索.*无法确认已联网/)
    else {
      expect(JSON.stringify(next.input)).toContain(annotation.url)
      expect(result.filter(item => item.source)).toEqual([{ source: { url: annotation.url, title: annotation.title } }])
    }
    expect(generate).toHaveBeenCalledTimes(required === "local" ? 0 : 1)
    expect(post.mock.calls.at(-1)![0]).not.toHaveProperty("tool_choice")
    if (!builtinSearch) expect(post.mock.calls.at(-1)![0]).not.toHaveProperty("tools")
    expect(result.at(-1)).toEqual({ text: "回答" })
  }
})

test("指定多项工具时直接自带搜索缺少证据仍报错，收到来源后停止不会接着调用", async () => {
  const controller = new AbortController()
  const request = options({ builtinSearch: true, requiredTools: ["web_search", "local"], signal: controller.signal })
  const skipped = vi.fn(async () => responses(answer))
  await expect(collect(streamResponses(request, skipped))).rejects.toThrow(/无法确认已联网/)
  expect(skipped).toHaveBeenCalledOnce()
  const post = vi.fn(async () => responses(cited))
  const run = streamResponses(request, post)
  expect((await run.next()).value).toEqual({ text: "今天晴" })
  expect((await run.next()).value).toMatchObject({ source: { url: annotation.url } })
  controller.abort()
  await expect(run.next()).rejects.toMatchObject({ name: "AbortError" })
  expect(post).toHaveBeenCalledOnce()
})

test.each([true, false])("失败的搜索项不进入工具续答，保留成功项和调用结果（回退 %s）", async fallback => {
  const failure = { ...failedHosted, id: "bad", error: { message: "denied sk-fake-text (request id: hidden)" } }
  for (const mixed of [true, false]) {
    const post = vi.fn()
    if (fallback) post.mockResolvedValueOnce(responses(web))
    post.mockResolvedValueOnce(responses(failure, ...(mixed ? [hostedCall] : []), count))
      .mockResolvedValueOnce(responses(answer))
    const chunks = await collect(streamResponses(options({ builtinSearch: !fallback }), post, async () => unsupported()))
    const last = post.mock.calls.at(-1)![0].input
    expect(JSON.stringify(last) + JSON.stringify(chunks)).not.toMatch(/sk-fake|request id|hidden/)
    expect(last).toContainEqual({ type: "function_call_output", call_id: "c", output: "共 3 个字符，去除空白后 2 个字符" })
    if (mixed) expect(last).toContainEqual({ type: "web_search_call", status: "completed" })
    if (!mixed) expect(chunks.map(chunk => chunk.activity).join("")).toContain("denied [已隐藏]")
    expect(chunks.at(-1)).toEqual({ text: "回答" })
  }
})

test("搜索进度有编号而失败事件仅有同一索引时，不能误报已联网", async () => {
  const post = vi.fn(async () => new Response(sse([
    { type: "response.web_search_call.in_progress", item_id: "one", output_index: 0 },
    { type: "response.web_search_call.failed", output_index: 0, error: { message: "retrieval rejected" } },
    complete(answer),
  ])))
  const request = options({ builtinSearch: true, requiredTools: ["web_search"] })
  await expect(collect(streamResponses(request, post))).rejects.toThrow(/搜索失败.*retrieval rejected/)
  expect(post).toHaveBeenCalledOnce()
})

test.each([null, {}, 4, false])("非数组 annotations=%j 不影响普通回答、有效引用和回退失败提示", async annotations => {
  const message = { type: "message", content: [{ type: "output_text", text: "正常回答", annotations }] }
  for (const mode of ["普通", "P4", "回退", "片段"]) {
    const post = vi.fn()
    if (mode === "回退") post.mockResolvedValueOnce(responses(web))
    const events = mode === "P4" ? [citationEvent] : mode === "片段" ? [
      { type: "response.content_part.done", part: { annotations } },
      { type: "response.output_item.done", item: message },
    ] : []
    post.mockResolvedValueOnce(new Response(sse([...events, complete(message)])))
    const input = options({ builtinSearch: mode === "P4", requiredTools: mode === "P4" || mode === "回退" ? ["web_search"] : [] })
    const chunks = await collect(streamResponses(input, post, async () => unsupported()))
    expect(chunks.filter(chunk => chunk.text)).toEqual([{ text: "正常回答" }])
    expect(chunks.filter(chunk => chunk.source)).toHaveLength(mode === "P4" ? 1 : 0)
    if (mode === "回退") expect(chunks.map(chunk => chunk.activity).join("")).toMatch(/HTTP 500.*无法确认已联网/)
    else expect(chunks.filter(chunk => chunk.activity)).toHaveLength(0)
  }
})

test("流式消息内容为空或缺少数组时保留其余正文和来源", async () => {
  for (const content of [null, {}, 7, false, [null, {}, { annotations: [null] }]]) {
    const item = { type: "message", content }
    const post = vi.fn(async () => new Response(sse([
      { type: "response.output_item.done", item }, citationEvent,
      { type: "response.completed", response: { output: [item, null, answer] } },
    ])))
    const result = await collect(streamResponses(options({ builtinSearch: true, tool: "web_search" }), post))
    expect(result).toContainEqual({ text: "回答" })
    expect(result.filter(chunk => chunk.source)).toEqual([{ source: { url: annotation.url, title: annotation.title } }])
  }
})

test.each([null, false, 3, {}, [null], [null, null]].map(output => ({ output })))("损坏的最终输出 %j 不能恢复分片中的生图调用", async ({ output }) => {
  const item = { type: "function_call", name: "generate_image", call_id: "draw", arguments: '{"prompt":"画画"}' }
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.completed", response: { status: "completed", output } },
  ]))).mockResolvedValueOnce(responses(answer))
  const generate = vi.fn()
  const run = collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
  await expect(run).rejects.toThrow(/响应格式有误|未返回可显示的内容/)
  expect(generate).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledOnce()
})

test("最终输出空项不能挤占原搜索索引，让同一调用的进度盖过失败项", async () => {
  const post = vi.fn(async () => new Response(sse([
    { type: "response.web_search_call.in_progress", item_id: "one", output_index: 1 },
    { type: "response.completed", response: { status: "completed", output: [
      null, { type: "web_search_call", status: "failed", error: { message: "rejected" } }, answer,
    ] } },
  ])))
  const request = options({ builtinSearch: true, requiredTools: ["web_search"] })
  await expect(collect(streamResponses(request, post))).rejects.toThrow(/搜索失败.*rejected/)
  expect(post).toHaveBeenCalledOnce()
})

test("最终输出缺失或为空数组时仍按流式分片恢复已有调用", async () => {
  for (const output of [undefined, []]) {
    const post = vi.fn().mockResolvedValueOnce(new Response(sse([
      { type: "response.output_item.added", output_index: 0, item: count },
      { type: "response.completed", response: { status: "completed", output } },
    ]))).mockResolvedValueOnce(responses(answer))
    const result = await collect(streamResponses(options(), post))
    expect(result).toContainEqual({ activity: "字数统计 · 共 3 个字符，去除空白后 2 个字符" })
    expect(result.at(-1)).toEqual({ text: "回答" })
    expect(post).toHaveBeenCalledTimes(2)
  }
})

test.each([
  [429, "Too many requests, wait 404 seconds", false],
  [403, "provider rejected account 405", false],
  [500, "quota 404 left", false],
  [404, "页面不存在", true],
  [405, "方法不可用", true],
  [500, "channel does not support /v1/alpha/search", true],
  [500, "/v1/alpha/search not supported", true],
] as const)("独立搜索只按真实状态码或明确的不支持说明切换渠道（%i %s）", async (status, message, fallback) => {
  const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(fallback ? cited : answer))
  const onSearchMode = vi.fn()
  const search = async () => Response.json({ error: { message } }, { status })
  const chunks = await collect(streamResponses(options({ onSearchMode }), post, search))
  expect(onSearchMode).toHaveBeenCalledTimes(fallback ? 1 : 0)
  if (fallback) expect(post.mock.calls[1][0].tools).toContainEqual({ type: "web_search" })
  else {
    expect(post.mock.calls[1][0].tools).not.toContainEqual({ type: "web_search" })
    expect(chunks.map(chunk => chunk.activity).join("")).toContain(message)
  }
})

test("联网回退后最后一个工具轮同时完成必用本机工具和生图，保留停止和未满足检查", async () => {
  const calculate = { ...count, name: "calculate", arguments: '{"a":6,"b":7,"operation":"add"}' }
  const draw = { ...count, call_id: "draw", name: "generate_image", arguments: '{"prompt":"画晴天"}' }
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  for (const scenario of ["全部", "停止", "缺图", "禁用"]) {
    const controller = new AbortController()
    const request = options({
      signal: controller.signal, requiredTools: ["web_search", "local", "image_generation"],
      enabledTools: scenario === "禁用" ? ["web_search", "calculate"] : undefined,
    })
    const post = vi.fn().mockResolvedValueOnce(responses(web)).mockResolvedValueOnce(responses(cited))
      .mockResolvedValueOnce(scenario === "缺图" ? responses(calculate) : responses(calculate, draw))
      .mockResolvedValueOnce(responses(answer))
    const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
    const run = async () => {
      const stream = streamResponses(request, post, async () => unsupported(), { generate, edit: vi.fn() })
      for await (const chunk of stream) if (scenario === "停止" && chunk.activity) controller.abort()
    }
    if (scenario === "停止") await expect(run()).rejects.toMatchObject({ name: "AbortError" })
    else if (scenario === "缺图") await expect(run()).rejects.toThrow(/未返回图像/)
    else if (scenario === "禁用") await expect(run()).rejects.toThrow(/未启用的工具/)
    else await run()
    const third = post.mock.calls[2][0]
    expect(third.tool_choice).toBe("required")
    expect(third.tools.map((tool: { name: string }) => tool.name)).toEqual(
      scenario === "禁用" ? ["calculate"] : ["calculate", "count_text", "generate_image"])
    expect(generate).toHaveBeenCalledTimes(scenario === "全部" ? 1 : 0)
    expect(post).toHaveBeenCalledTimes(scenario === "停止" || scenario === "禁用" ? 3 : 4)
    if (scenario === "全部") {
      const final = post.mock.calls[3][0]
      expect(final).not.toHaveProperty("tools")
      expect(final).not.toHaveProperty("tool_choice")
      expect(final.input.slice(-2)).toEqual([
        { type: "function_call_output", call_id: "c", output: "13" },
        { type: "function_call_output", call_id: "draw", output: expect.stringContaining("已生成 img1") },
      ])
    }
  }
})
