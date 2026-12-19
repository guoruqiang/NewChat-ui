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
const count = { type: "function_call", call_id: "c", name: "count_text", arguments: '{"text":"你 好"}' }
const answer = { type: "message", content: [{ type: "output_text", text: "回答" }] }
const responses = (...output: object[]) => Response.json({ output })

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

test("第八次函数调用可以执行，超出上限、重复编号或未授权时整批不执行", async () => {
  const batch = Array.from({ length: 8 }, (_, n) => ({ ...web, call_id: "q" + n }))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  const post = vi.fn().mockResolvedValueOnce(responses(...batch)).mockResolvedValueOnce(responses(answer))
  await collect(streamResponses(options(), post, search))
  expect(search).toHaveBeenCalledTimes(8)
  search.mockClear()
  for (const [items, message] of [
    [[...batch, web], /八次/],
    [[web, web], /编号/],
    [[web, { ...count, call_id: "" }], /编号/],
    [[web, { ...count, name: "shell" }], /未启用/],
    [[web, { ...count, namespace: "other" }], /未启用/],
    [[web, { ...web, call_id: "q", arguments: "{" }], /无法解析/],
  ] as const) {
    await expect(collect(streamResponses(options(), async () => responses(...items), search))).rejects.toThrow(message)
  }
  expect(search).not.toHaveBeenCalled()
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

test("兼容接口每次提问最多四轮，对话请求达到上限时不再执行搜索", async () => {
  const post = vi.fn(async () => Response.json({ choices: [{ finish_reason: "tool_calls", message: {
    tool_calls: [{ id: "s", type: "function", function: { name: "web_run", arguments: web.arguments } }],
  } }] }))
  const search = vi.fn(async () => Response.json({ output: "结果" }))
  await expect(collect(streamChatCompletions(options({ protocol: "chat" }), post, search))).rejects.toThrow(/四轮/)
  expect(post).toHaveBeenCalledTimes(4)
  expect(search).toHaveBeenCalledTimes(3)
})

test("兼容接口按编号拼接交错的调用，保留本轮思考，搜索异常只回传简短提示并继续回答", async () => {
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
  const search = vi.fn(async () => Response.json({ error: "服务内部信息" }, { status: 500 }))
  const result = await collect(streamChatCompletions(options({ protocol: "chat" }), post, search))
  expect(result).toContainEqual({ searching: "", activity: "联网搜索不可用" })
  expect(result.at(-1)).toEqual({ text: "继续回答" })
  const body = post.mock.calls[1][0]
  expect(body.messages.slice(-3)).toMatchObject([
    { role: "assistant", reasoning_content: "核对", tool_calls: [
      { id: "s", function: { name: "web_run", arguments: web.arguments } }, { id: "c", function: { name: count.name, arguments: count.arguments } },
    ] },
    { role: "tool", tool_call_id: "s", content: expect.stringContaining("HTTP 500") },
    { role: "tool", tool_call_id: "c", content: expect.stringContaining("共 3 个字符") },
  ])
  expect(JSON.stringify(body)).not.toContain("服务内部信息")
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
