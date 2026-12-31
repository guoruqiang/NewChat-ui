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

test("开头的系统消息放进 instructions，没有时轻度不带、思考量大时带简短说明，其他厂商照旧", async () => {
  const send = async (values: Partial<ChatRequest>) => {
    const post = vi.fn(async (_body: object) => new Response(sse([completed(final)])))
    for await (const _ of streamResponses({ ...question(), ...values }, post)) { /* 读完 */ }
    return JSON.parse(JSON.stringify(post.mock.calls[0][0])) as { instructions?: string; input: object[] }
  }
  const user = { role: "user" as const, content: "试验" }, system = (content: string) => ({ role: "system" as const, content })
  for (const effort of [undefined, "low"]) expect(await send({ effort })).not.toHaveProperty("instructions")
  for (const effort of ["medium", "high", "xhigh", "ultra"]) expect((await send({ effort })).instructions).toBe("你是通用聊天助手，遵循系统消息和用户的要求。")
  const messages = [system("项目说明"), system("只给结论"), user, system("后来的补充"), user]
  for (const effort of ["low", "high"]) {
    expect(await send({ effort, messages })).toMatchObject({ instructions: "项目说明\n\n只给结论", input: [user, messages[3], user] })
  }
  const other = await send({ model: "deepseek-chat", effort: "high", messages })
  expect(other).not.toHaveProperty("instructions")
  expect(other.input).toEqual(messages)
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

test("思考摘要换段和换轮时空一行，同一段的分片直接相连", async () => {
  const think = (delta: string, summary_index: number) =>
    ({ type: "response.reasoning_summary_text.delta", item_id: "r", output_index: 0, summary_index, delta })
  const read = async (...rounds: object[][]) => {
    const post = vi.fn()
    for (const round of rounds) post.mockResolvedValueOnce(new Response(sse(round)))
    let text = ""
    for await (const chunk of streamResponses({ ...question(), enabledTools: ["calculate"] }, post)) text += chunk.reasoning ?? ""
    return text
  }
  const sum = { ...call, namespace: undefined, name: "calculate", arguments: '{"a":1,"b":2,"operation":"add"}' }
  const last = [think("第三段", 0), { type: "response.output_text.delta", delta: "3" }, completed()]
  expect(await read([think("第一", 0), think("段", 0), think("第二段", 1), completed(sum)], last)).toBe("第一段\n\n第二段\n\n第三段")
  // 渠道不逐段发送时，从完成帧读取。
  expect(await read([completed({ type: "reasoning", id: "r", summary: [{ text: "甲" }, { text: "乙" }] }, final)])).toBe("甲\n\n乙")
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

test.each([404, 405])("默认接口返回 %i 时提示检查地址和渠道，不自动重复发送", async status => {
  await login()
  const fetchMock = vi.fn(async () => new Response(null, { status }))
  vi.stubGlobal("fetch", fetchMock)
  await expect(apiClient.streamChat(question()).next()).rejects.toThrow(/接口地址.*渠道/)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test("继续旧版的聊天补全任务时使用原格式，保留停止与推理设置", async () => {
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

const drawnPng = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const hostedItem = { type: "image_generation_call", id: "exec-1", status: "completed", result: drawnPng, revised_prompt: "银杏叶" }
const hostedFrames = [
  { type: "response.output_item.added", output_index: 0, item: { ...hostedItem, status: "in_progress", result: null } },
  { type: "response.image_generation_call.in_progress", output_index: 0, item_id: "exec-1" },
  { type: "response.image_generation_call.generating", output_index: 0, item_id: "exec-1" },
  { type: "response.image_generation_call.completed", output_index: 0, item_id: "exec-1" },
  { type: "response.output_item.done", output_index: 0, item: hostedItem },
]
const says = (...parts: string[]) => parts.map(delta => ({ type: "response.output_text.delta", output_index: 1, delta }))
async function replies(frames: object[], values: Partial<ChatRequest> = {}) {
  const chunks = []
  for await (const chunk of streamResponses({ ...question(), ...values }, async () => new Response(sse(frames)))) chunks.push(chunk)
  return chunks
}

test("渠道自己画好的图只显示一次，去掉正文里打不开的占位", async () => {
  const picture = [{ drawing: true }, { drawing: false, image: "data:image/png;base64," + drawnPng }]
  const message = (text: string) => ({ type: "message", content: [{ type: "output_text", text }] })
  expect(await replies([...hostedFrames, ...says("", "![银杏", "叶](atta", "chment)", "画好了!", "还要改吗"),
    completed(hostedItem, message("![银杏叶](attachment)画好了!还要改吗"))]))
    .toEqual([...picture, { text: "画好了" }, { text: "!还要改吗" }])
  // 只有占位时，图片就是完整的回答。
  for (const values of [{}, { requiredTools: ["image_generation"] as const }]) {
    expect(await replies([...hostedFrames, ...says("![白底插画](generated image)"),
      completed(hostedItem, message("![白底插画](generated image)"))], values)).toEqual(picture)
  }
  // 结尾没收全的内容照原样放出，网上的图片不去掉。
  expect(await replies([...hostedFrames, ...says("看 ![图](https://example.test/a.png) 和", "![半"), completed(hostedItem)]))
    .toEqual([...picture, { text: "看 ![图](https://example.test/a.png) 和" }, { text: "![半" }])
  // 只在完成帧里给出图片。
  expect(await replies([completed(hostedItem, message("![图](attachment)好了"))])).toEqual([picture[1], { text: "好了" }])
  // 没有图片时不改正文。
  expect(await replies([...says("![图](attachment)"), completed()])).toEqual([{ text: "![图](attachment)" }])
})

test("渠道自己画图失败时显示原因，图片损坏时说明", async () => {
  const failed = { type: "image_generation_call", id: "exec-1", status: "failed", error: { code: "moderation", message: "内容不合规" } }
  expect(await replies([hostedFrames[0], { type: "response.output_item.done", output_index: 0, item: failed }, ...says("没有画成"), completed(failed)]))
    .toEqual([{ drawing: true }, { drawing: false, activity: "图像生成不可用：内容不合规" }, { text: "没有画成" }])
  expect(await replies([completed({ ...hostedItem, result: "AAAA" }, final)]))
    .toEqual([{ drawing: false, activity: "图像生成不可用：图像格式无效。" }, { text: "结果是 20" }])
})

test("画图后还要调用工具时，续答只说明已经画过，不发回图片", async () => {
  const bodies: string[] = []
  const post = async (body: object) => {
    bodies.push(JSON.stringify(body))
    return new Response(sse(bodies.length === 1 ? [...hostedFrames, completed(hostedItem, call)] : [completed(final)]))
  }
  const chunks = []
  for await (const chunk of streamResponses(question(), post)) chunks.push(chunk)
  expect(chunks).toMatchObject([{ drawing: true }, { drawing: false }, { activity: "计算器 · 20" }, { text: "结果是 20" }])
  expect(JSON.parse(bodies[1]).input.slice(1)).toMatchObject([
    { role: "assistant", content: "［已生成图片，用户已看到］" }, { type: "function_call" }, { type: "function_call_output" }])
  expect(bodies[1]).not.toContain(drawnPng)
})
