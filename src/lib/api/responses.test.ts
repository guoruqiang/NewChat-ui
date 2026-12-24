import { expect, test, vi } from "vitest"
import { login, sse } from "@/test/chat"
import { site } from "@/config/site"
import { apiClient } from "./client"
import { responseBody, streamResponses } from "./responses"
import type { ChatRequest } from "@/lib/types"

function question(): ChatRequest {
  return { model: "gpt-6.3-astra", signal: new AbortController().signal,
    messages: [{ role: "user", content: "试验" }] }
}

function completed(...output: object[]) {
  return { type: "response.completed", response: { output } }
}

const call = { type: "function_call", call_id: "call-1", name: "calculate", id: "fc_123",
  arguments: JSON.stringify({ a: 4, b: 5, operation: "multiply" }) }
const final = { type: "message", content: [{ type: "output_text", text: "结果是 20" }] }

test("默认 Responses 请求无存储、无强制调用及推理覆盖，按需发送图片、思考强度和联网参数", () => {
  const auto = JSON.parse(JSON.stringify(responseBody(question())))
  expect(auto).toMatchObject({ tools: [
    { type: "function", name: "web_run" },
    { type: "function", name: "calculate" }, { type: "function", name: "count_text" },
    { type: "function", name: "generate_image" },
  ] })
  expect(auto).not.toHaveProperty("tool_choice")
  expect(auto).not.toHaveProperty("reasoning")
  expect(JSON.parse(JSON.stringify(responseBody({ ...question(), enabledTools: [] })))).toEqual({
    model: "gpt-6.3-astra", input: [{ role: "user", content: "试验" }], stream: true, store: false,
  })
  expect(responseBody({ ...question(), tool: "web_search", effort: "high",
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }],
  })).toMatchObject({
    input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AA==" }] }],
    reasoning: { effort: "high", summary: "auto" }, tools: [
      { type: "function", name: "web_run" },
    ], tool_choice: "required",
  })
})

test("本机计算仅回传函数输出和本轮必要的上下文，不用远端会话编号", async () => {
  const bodies: string[] = []
  const chunks = []
  const post = async (body: object) => {
    bodies.push(JSON.stringify(body))
    return new Response(sse([bodies.length === 1 ? completed(
      { type: "reasoning", id: "rs_123", encrypted_content: "本轮状态" }, call,
    ) : completed(final)]))
  }
  for await (const chunk of streamResponses({ ...question(), tool: "local" }, post)) chunks.push(chunk)
  expect(bodies).toHaveLength(2)
  expect(JSON.parse(bodies[1])).toMatchObject({ store: false, input: [
    { role: "user" }, { type: "reasoning", encrypted_content: "本轮状态" }, { type: "function_call", name: "calculate" },
    { type: "function_call_output", call_id: "call-1", output: "20" },
  ] })
  expect(bodies[1]).not.toMatch(/rs_123|fc_123|previous_response_id/)
  expect(chunks).toEqual([{ activity: "计算器 · 20" }, { text: "结果是 20" }])
})

test("限定本机函数白名单与轮次，工具关闭时绝不回传", async () => {
  for (const type of ["关闭", "未授权", "循环"]) {
    const post = vi.fn(async () => new Response(sse([completed(type === "未授权" ? { ...call, name: "unknown" } : call)])))
    await expect(async () => {
      for await (const _ of streamResponses({ ...question(), enabledTools: type === "关闭" ? [] : ["calculate"] }, post)) { /* 读完 */ }
    }).rejects.toMatchObject({ kind: "server" })
    expect(post).toHaveBeenCalledTimes(type === "循环" ? 4 : 1)
  }
})

test("搜索来源去重，拒绝脚本链接，不重复输出最终文本和思考摘要", async () => {
  const annotation = { type: "url_citation", title: "参考", url: "https://example.test/page" }
  const web = { ...call, namespace: "web", name: "run", arguments: '{"search_query":[{"q":"天气"}]}' }
  const post = vi.fn().mockResolvedValueOnce(new Response(sse([completed(web)]))).mockResolvedValueOnce(new Response(sse([
    { type: "response.reasoning_summary_text.delta", delta: "摘要" },
    { type: "response.output_text.delta", delta: "回答" },
    { type: "response.output_text.annotation.added", annotation },
    completed({ type: "reasoning", summary: [{ text: "摘要" }] }, { type: "message",
      content: [{ text: "回答", annotations: [annotation, { ...annotation, url: "javascript:test()" }] }] }),
  ])))
  const search = async () => Response.json({ output: "资料", results: [annotation, { url: "javascript:test()" }] })
  const result = []
  for await (const chunk of streamResponses({ ...question(), requiredTools: ["web_search"] }, post, search)) result.push(chunk)
  expect(result).toEqual([{ searching: "天气" }, { source: { url: annotation.url, title: "参考" } },
    { searching: "" }, { reasoning: "摘要" }, { text: "回答" }])
})

test("非流式返回的图像只接受本地内容，未实际联网时给出提示", async () => {
  const post = async () => Response.json({ output: [
    { type: "function_call", name: "generate_image", call_id: "draw", arguments: '{"prompt":"圆点"}' },
  ] })
  const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
  const generate = async () => Response.json({ data: [{ b64_json: png }] })
  const result = streamResponses({ ...question(), tool: "image_generation" }, post, undefined, { generate, edit: vi.fn() })
  expect((await result.next()).value).toEqual({ drawing: true })
  expect((await result.next()).value).toEqual({ drawing: false, image: "data:image/png;base64," + png,
    imageMeta: expect.objectContaining({ prompt: "圆点", size: "auto" }) })
  const reader = streamResponses({ ...question(), tool: "web_search" }, async () => new Response(sse([completed(final)])))
  await reader.next()
  await expect(reader.next()).rejects.toThrow(/无法确认已联网/)
})

test("响应中断时保留已有内容，流内错误分类，取消不会执行下一次调用", async () => {
  const reader = streamResponses(question(), async () => new Response(sse([{ type: "response.output_text.delta", delta: "前文" }])))
  expect((await reader.next()).value).toEqual({ text: "前文" })
  await expect(reader.next()).rejects.toThrow(/未完整返回/)
  const failed = { type: "response.failed", response: { error: { code: "insufficient_user_quota" } } }
  await expect(streamResponses(question(), async () => new Response(sse([failed]))).next()).rejects.toMatchObject({ kind: "quota" })
  const controller = new AbortController()
  const post = vi.fn(async () => new Response(sse([completed(call)])))
  const run = streamResponses({ ...question(), signal: controller.signal, tool: "local" }, post)
  await run.next()
  controller.abort()
  await expect(run.next()).rejects.toMatchObject({ name: "AbortError" })
  expect(post).toHaveBeenCalledTimes(1)
})

test.each([404, 405])("默认接口返回 %i 时提示手动切换，不自动重复发送", async status => {
  await login()
  const fetchMock = vi.fn(async () => new Response(null, { status }))
  vi.stubGlobal("fetch", fetchMock)
  await expect(apiClient.streamChat(question()).next()).rejects.toThrow(/设置 → 模型.*对话接口/)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test("显式改用兼容接口后才使用聊天补全格式，保留停止与推理设置", async () => {
  await login()
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(sse([{ choices: [{ delta: { content: "正常" } }] }])))
  vi.stubGlobal("fetch", fetchMock)
  const run = apiClient.streamChat({ ...question(), protocol: "chat", effort: "high" })
  expect((await run.next()).value).toEqual({ text: "正常" })
  expect(fetchMock.mock.calls[0][0]).toBe(site.apiBase + "/v1/chat/completions")
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
    messages: question().messages, store: false, reasoning_effort: "high",
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})
