import { expect, test, vi } from "vitest"
import { parseSite } from "@/config/site"
import { sse } from "@/test/chat"
import type { ChatDelta, ChatRequest } from "@/lib/types"
import { previewUrls, rememberPreview } from "./image-preview"
import { streamChatCompletions } from "./chat-completions"
import { streamResponses } from "./responses"
import { createToolRun } from "./tools"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const image = "data:image/png;base64," + png
const draw = { type: "function_call", call_id: "draw", name: "generate_image", arguments: '{"prompt":"画落日"}' }
const edit = { type: "function_call", call_id: "edit", name: "edit_image", arguments: '{"prompt":"改蓝天","image_id":"img1"}' }
const answer = { type: "message", content: [{ type: "output_text", text: "继续回答" }] }
const output = (...items: object[]) => Response.json({ output: items })

function options(extra: Partial<ChatRequest> = {}): ChatRequest {
  return { model: "chat", imageModel: "paint", messages: [{ role: "user", content: "问题" }],
    signal: new AbortController().signal, ...extra }
}

async function collect(stream: AsyncIterable<ChatDelta>) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test("图像模型默认值、空白、站点覆盖和错误类型", () => {
  const apiBase = "https://example.test"
  for (const imageModel of [undefined, " "]) {
    expect(parseSite({ apiBase, imageModel }, apiBase).imageModel).toBe("gpt-image-2.6-flare")
  }
  expect(parseSite({ apiBase, imageModel: "  channel-image " }, apiBase).imageModel).toBe("channel-image")
  expect(() => parseSite({ apiBase, imageModel: 42 }, apiBase)).toThrow(/imageModel/)
})

test("直接执行图像工具也按当前权限检查，无需先生成请求参数", async () => {
  const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const editImage = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const tools = createToolRun(options({ tool: "image_generation" }), undefined, { generate, edit: editImage })
  const run = tools.execute([draw], 1)
  expect((await run.next()).value).toEqual({ drawing: true })
  expect((await run.next()).value).toEqual({ drawing: false, image })
  expect(await run.next()).toMatchObject({ done: true, value: [{ call_id: "draw", output: expect.stringContaining("已生成 img1") }] })
  tools.finish()
  expect(await collect(tools.execute([edit], 2))).toEqual([{ drawing: true }, { drawing: false, image }])
  expect(generate).toHaveBeenCalledOnce()
  expect(editImage).toHaveBeenCalledOnce()
})

test.each(["responses", "chat"] as const)("%s 图像参数不是字符串或缺失时拒绝执行，模型可用原编号纠正", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  for (const args of [[draw.arguments], null, undefined, { prompt: "无效" }, 0]) {
    const reply = (value: unknown) => protocol === "responses" ? output({ ...draw, arguments: value }) : Response.json({
      choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
        { id: draw.call_id, type: "function", function: { name: draw.name, arguments: value } },
      ] } }],
    })
    const final = protocol === "responses" ? output(answer) :
      Response.json({ choices: [{ message: { content: "继续回答" }, finish_reason: "stop" }] })
    const post = vi.fn().mockResolvedValueOnce(reply(args)).mockResolvedValueOnce(reply(draw.arguments))
      .mockResolvedValueOnce(final)
    const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
    await collect(stream(options({ protocol, tool: "image_generation" }), post, vi.fn(), { generate, edit: vi.fn() }))
    expect(post.mock.calls[1][0].tool_choice).toBe("required")
    const last = post.mock.calls[2][0]
    expect(protocol === "chat" ? last.messages[1].tool_calls[0].function.arguments : last.input[1].arguments).toBe("{}")
    expect(protocol === "chat" ? last.messages[2].content : last.input[2].output).toContain("参数无效")
    expect(protocol === "chat" ? last.messages[4].content : last.input[4].output).toContain("已生成 img1")
    expect(generate).toHaveBeenCalledOnce()
  }
})

test.each(["responses", "chat"] as const)("%s 参数分片含数组时不能拼成有效的生图调用", async protocol => {
  const events = protocol === "responses" ? [
    { type: "response.output_item.added", output_index: 0, item: { ...draw, arguments: "" } },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: '{"prompt":' },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: ['"夕阳"'] },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: "}" },
    { type: "response.output_item.done", output_index: 0, item: draw },
    { type: "response.completed", response: { output: [draw] } },
  ] : [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: draw.call_id, function: { name: draw.name, arguments: '{"prompt":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ['"夕阳"'] } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] }, finish_reason: "tool_calls" }] },
  ]
  const final = protocol === "responses" ? output(answer) :
    Response.json({ choices: [{ message: { content: "继续回答" }, finish_reason: "stop" }] })
  const post = vi.fn().mockResolvedValueOnce(new Response(sse(events))).mockResolvedValueOnce(final)
  const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const chunks = await collect(stream(options({ protocol }), post, vi.fn(), { generate, edit: vi.fn() }))
  expect(generate).not.toHaveBeenCalled()
  expect(chunks).toEqual([{ text: "继续回答" }])
  const last = post.mock.calls[1][0]
  expect(protocol === "chat" ? last.messages[1].tool_calls[0].function.arguments : last.input[1].arguments).toBe("{}")
  expect(protocol === "chat" ? last.messages[2].content : last.input[2].output).toContain("参数无效")
})

test("图像只接受允许的参数和本轮开始时可用的编号，未启用的工具整批拒绝", async () => {
  const endpoints = { generate: vi.fn(), edit: vi.fn() }
  const input = options({ editableImages: [{ role: "user", image }] })
  for (const args of [
    { prompt: "画", n: 3 }, { prompt: "画", model: "别的模型" }, { prompt: "画", size: "large" },
    { prompt: "画", quality: "hd" }, { prompt: "画", background: "blue" }, { prompt: "  " },
  ]) {
    const post = vi.fn(async (_body: object) => output({ ...draw, arguments: JSON.stringify(args) }))
    await expect(collect(streamResponses(input, post, undefined, endpoints))).rejects.toThrow(/连续两次.*图像参数/)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0]).toMatchObject({ input: [
      { role: "user" }, { type: "function_call", call_id: "draw" },
      { type: "function_call_output", call_id: "draw", output: expect.stringContaining("图像参数") },
    ] })
  }
  expect(endpoints.generate).not.toHaveBeenCalled()
  for (const image_id of ["img2", "https://unknown.example.test/photo", "../../file", image]) {
    const post = vi.fn().mockResolvedValueOnce(output(draw, { ...edit, arguments: JSON.stringify({ prompt: "改", image_id }) }))
      .mockResolvedValueOnce(output(answer))
    endpoints.generate.mockResolvedValueOnce(Response.json({ data: [{ b64_json: png }] }))
    await collect(streamResponses(input, post, undefined, endpoints))
    expect(endpoints.generate).toHaveBeenCalledOnce()
    expect(endpoints.edit).not.toHaveBeenCalled()
    expect(post.mock.calls[1][0].input.slice(-2)).toEqual([
      { type: "function_call_output", call_id: "draw", output: expect.stringContaining("已生成 img2") },
      { type: "function_call_output", call_id: "edit", output: expect.stringMatching(/参数无效.*编号无效/) },
    ])
    endpoints.generate.mockClear()
  }
  for (const call of [edit, draw]) {
    await expect(collect(streamResponses({ ...input, enabledTools: [] }, async () => output(call), undefined, endpoints)))
      .rejects.toThrow(/未启用/)
  }
  await expect(collect(streamResponses(options(), async () => output(draw, edit), undefined, endpoints)))
    .rejects.toThrow(/未启用/)
  expect(endpoints.generate).not.toHaveBeenCalled()
  expect(endpoints.edit).not.toHaveBeenCalled()
})

test("必用改图的编号无效时先交回错误，沿用调用编号纠正，重复的改图不再计费", async () => {
  const post = vi.fn().mockResolvedValueOnce(output({ ...edit, arguments: '{"prompt":"画","image_id":"img9"}' }))
    .mockResolvedValueOnce(output(edit, edit)).mockResolvedValueOnce(output(edit)).mockResolvedValueOnce(output(answer))
  const endpoints = { generate: vi.fn(), edit: vi.fn(async () => Response.json({ data: [{ b64_json: png }] })) }
  const input = options({ tool: "image_generation", editableImages: [{ role: "user", image }] })
  const chunks = await collect(streamResponses(input, post, undefined, endpoints))
  expect(chunks).toEqual([{ drawing: true }, { drawing: false, image }, { text: "继续回答" }])
  expect(endpoints.generate).not.toHaveBeenCalled()
  expect(endpoints.edit).toHaveBeenCalledOnce()
  expect(post.mock.calls[1][0].tool_choice).toBe("required")
  expect(post.mock.calls[2][0]).not.toHaveProperty("tool_choice")
  const results = post.mock.calls[3][0].input.filter((item: { type: string }) => item.type === "function_call_output")
  expect(results[0]).toMatchObject({ call_id: "edit", output: expect.stringMatching(/参数无效.*编号无效/) })
  expect(results.slice(1)).toEqual(Array(3).fill({ type: "function_call_output", call_id: "edit",
    output: "已生成 img2。图片已展示，请用一两句话回应。" }))
})

test("重复的生图编号不再请求图像端点，失败原因也原样复用", async () => {
  const post = vi.fn().mockResolvedValueOnce(output(draw, draw)).mockResolvedValueOnce(output(draw))
    .mockResolvedValueOnce(output(answer))
  const endpoints = { generate: vi.fn(async () =>
    Response.json({ error: { message: "blocked sk-secret" } }, { status: 500 })), edit: vi.fn() }
  const chunks = await collect(streamResponses(options(), post, undefined, endpoints))
  expect(endpoints.generate).toHaveBeenCalledOnce()
  expect(chunks).toEqual([
    { drawing: true }, { drawing: false, activity: "图像生成不可用：HTTP 500 blocked [已隐藏]" }, { text: "继续回答" },
  ])
  const results = post.mock.calls[2][0].input.filter((item: { type: string }) => item.type === "function_call_output")
  expect(results[0]).toMatchObject({ call_id: "draw", output: expect.stringContaining("HTTP 500 blocked [已隐藏]") })
  expect(results).toEqual(Array(3).fill(results[0]))
})

test("本问先生成后编辑，编辑接口收到文件，续答只收到编号", async () => {
  const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output(edit)).mockResolvedValueOnce(output(answer))
  const success = async () => Response.json({ data: [{ b64_json: png }] })
  const endpoints = { generate: vi.fn(success), edit: vi.fn((_body: object) => success()) }
  const result = await collect(streamResponses(options({ tool: "image_generation" }), post, undefined, endpoints))
  expect(result).toEqual([{ drawing: true }, { drawing: false, image },
    { drawing: true }, { drawing: false, image }, { text: "继续回答" }])
  const form = endpoints.edit.mock.calls[0][0] as FormData
  expect(form.get("model")).toBe("paint")
  expect(form.get("prompt")).toBe("改蓝天")
  expect((form.get("image") as File).type).toBe("image/png")
  const second = post.mock.calls[1][0]
  expect(second).not.toHaveProperty("tool_choice")
  expect(second.tools.at(-1)).toMatchObject({ name: "edit_image", parameters: { properties: { image_id: { enum: ["img1"] } } } })
  expect(post.mock.calls[2][0].input.at(-1).output).toContain("已生成 img2")
  expect(JSON.stringify(post.mock.calls)).not.toContain(png)
})

test("兼容接口的编辑失败不重传附件，不重复计费，保留本次调用编号", async () => {
  const post = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{
    message: { tool_calls: [{ id: "e1", type: "function", function: { name: edit.name, arguments: edit.arguments } }] },
    finish_reason: "tool_calls",
  }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "给出修改建议" } }] }))
  const endpoints = { generate: vi.fn(), edit: vi.fn(async () => Response.json({ error: { message: "内部错误" } }, { status: 429 })) }
  const input = options({ protocol: "chat", requiredTools: ["image_generation"], editableImages: [{ role: "user", image }],
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }, { type: "text", text: "改图" }] }] })
  const result = await collect(streamChatCompletions(input, post, vi.fn(), endpoints))
  expect(result).toEqual([
    { drawing: true }, { drawing: false, activity: "图像生成不可用：HTTP 429 请求过于频繁，请稍后再试。" }, { text: "给出修改建议" },
  ])
  expect(endpoints.edit).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][0].tools.map((it: { function: { name: string } }) => it.function.name))
    .toEqual(["generate_image", "edit_image"])
  const body = post.mock.calls[1][0]
  expect(body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "e1", content: expect.stringContaining("HTTP 429") })
  expect(JSON.stringify(body)).not.toMatch(/base64|generate_image/)
})

test("无效响应和不安全的地址不下载，交回错误后继续回答", async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal("fetch", fetchMock)
  for (const item of [{}, { b64_json: "<html>" }, { b64_json: png.slice(0, -8) }, { url: "javascript:alert(1)" }, { url: "https://user:pass@example.test" }]) {
    const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output(answer))
    const endpoints = { generate: async () => Response.json({ data: [item] }), edit: vi.fn() }
    const result = await collect(streamResponses(options(), post, undefined, endpoints))
    expect(result).toContainEqual({ drawing: false, activity: expect.stringMatching(/^图像生成不可用：/) })
    expect(result.at(-1)).toEqual({ text: "继续回答" })
  }
  expect(fetchMock).not.toHaveBeenCalled()
})

test("停止生成时不调用图像端点，下载中取消时不展示临时链接或发起续答", async () => {
  for (const download of [false, true]) {
    const controller = new AbortController()
    const post = vi.fn(async () => output(draw))
    const endpoints = {
      generate: vi.fn(async () => Response.json({ data: [{ url: "https://images.example.test/x" }] })),
      edit: vi.fn(),
    }
    vi.stubGlobal("fetch", vi.fn(async () => {
      controller.abort()
      throw controller.signal.reason
    }))
    const reader = streamResponses(options({ signal: controller.signal }), post, undefined, endpoints)
    expect((await reader.next()).value).toEqual({ drawing: true })
    if (!download) controller.abort()
    await expect(reader.next()).rejects.toMatchObject({ name: "AbortError" })
    expect(post).toHaveBeenCalledOnce()
    expect(endpoints.generate).toHaveBeenCalledTimes(download ? 1 : 0)
  }
})

test("两种协议正常结束时允许只给图，缺图和未完成的续答仍会报错", async () => {
  const endpoints = { generate: async () => Response.json({ data: [{ b64_json: png }] }), edit: vi.fn() }
  const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output())
  expect(await collect(streamResponses(options(), post, undefined, endpoints))).toContainEqual({ drawing: false, image })
  await expect(collect(streamResponses(options(), async () => output()))).rejects.toThrow(/未返回/)
  for (const finish_reason of ["stop", "length"]) {
    const chat = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{
      message: { tool_calls: [{ id: "a", type: "function", function: { name: draw.name, arguments: draw.arguments } }] },
      finish_reason: "tool_calls",
    }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "" }, finish_reason }] }))
    const result = collect(streamChatCompletions(options({ protocol: "chat" }), chat, vi.fn(), endpoints))
    if (finish_reason === "stop") await expect(result).resolves.toContainEqual({ drawing: false, image })
    else await expect(result).rejects.toThrow(/未返回/)
  }
})

test("临时预览按登录、会话和消息隔离，导入的副本不会误用原会话的地址", () => {
  const session = { apiBase: "https://example.test", accountId: "example", apiKey: "sk-test" }
  const url = "https://images.example.test/temp"
  rememberPreview(session, "thread", "message", url)
  expect(previewUrls(session, "thread", "message")).toEqual([url])
  expect(previewUrls({ ...session }, "thread", "message")).toBeUndefined()
  expect(previewUrls(session, "import", "message")).toBeUndefined()
  expect(previewUrls(session, "thread", "next")).toBeUndefined()
  expect(previewUrls(null, "thread", "message")).toBeUndefined()
})
