import { expect, test, vi } from "vitest"
import { grantImage, grantImageEdit, takeRevision } from "@/features/artifacts/grant"
import type { ThreadMessage } from "@assistant-ui/react"
import { validImageOptions } from "@/lib/image-options"
import { branchImage, directImageTask, requestImage } from "./images"
import { parseSite } from "@/config/site"
import { login, sse } from "@/test/chat"
import { legacyBrowser } from "@/test/legacy"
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
  expect((await run.next()).value).toEqual({ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) })
  expect(await run.next()).toMatchObject({ done: true, value: [{ call_id: "draw", output: expect.stringContaining("已生成 img1") }] })
  tools.finish()
  expect(await collect(tools.execute([edit], 2))).toEqual([{ drawing: true }, { drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) }])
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
    ...[null, 0, -1, 5, 1.5, "2", true].map(count => ({ prompt: "画", count })),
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
  expect(chunks).toEqual([{ drawing: true }, { drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) }, { text: "继续回答" }])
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
  expect(result).toEqual([{ drawing: true }, { drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) },
    { drawing: true }, { drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) }, { text: "继续回答" }])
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
    { drawing: true }, { drawing: false, activity: "图像生成不可用：HTTP 429 请求过于频繁，请稍后再试。内部错误" }, { text: "给出修改建议" },
  ])
  expect(endpoints.edit).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][0].tools.map((it: { function: { name: string } }) => it.function.name))
    .toEqual(["generate_image", "edit_image"])
  const body = post.mock.calls[1][0]
  expect(body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "e1", content: expect.stringContaining("HTTP 429") })
  expect(JSON.stringify(body)).not.toContain("base64")
  expect(JSON.stringify(body.tools)).toContain("generate_image")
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

test("缺少 URL.canParse 的旧版浏览器仍能下载接口返回的图片地址", async () => {
  legacyBrowser()
  const fetchMock = vi.fn(async () => new Response(Uint8Array.from(atob(png), c => c.charCodeAt(0)), {
    headers: { "Content-Type": "image/png" },
  }))
  vi.stubGlobal("fetch", fetchMock)
  const endpoints = { generate: async () => Response.json({ data: [{ url: "https://images.example.test/x.png" }] }), edit: vi.fn() }
  const result = await requestImage({ prompt: "画落日" }, options(), endpoints)
  expect(fetchMock).toHaveBeenCalledWith("https://images.example.test/x.png", expect.anything())
  expect(result.image).toBe(image)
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
  expect(await collect(streamResponses(options(), post, undefined, endpoints))).toContainEqual({ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) })
  const blank = vi.fn().mockResolvedValueOnce(output(draw))
    .mockResolvedValueOnce(output({ type: "message", content: [{ type: "output_text", text: "\n " }] }))
  expect(await collect(streamResponses(options(), blank, undefined, endpoints))).toContainEqual({ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) })
  expect(blank).toHaveBeenCalledTimes(2)
  await expect(collect(streamResponses(options(), async () => output()))).rejects.toThrow(/未返回/)
  for (const finish_reason of ["stop", "length"]) {
    const chat = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{
      message: { tool_calls: [{ id: "a", type: "function", function: { name: draw.name, arguments: draw.arguments } }] },
      finish_reason: "tool_calls",
    }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "" }, finish_reason }] }))
    const result = collect(streamChatCompletions(options({ protocol: "chat" }), chat, vi.fn(), endpoints))
    if (finish_reason === "stop") await expect(result).resolves.toContainEqual({ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) })
    else await expect(result).rejects.toThrow(/长度上限/)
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

test.each(["responses", "chat"] as const)("%s 生图同批和跨轮默认只生成一张，重复编号复用，下一问重新计数", async protocol => {
  const stream = protocol === "chat" ? streamChatCompletions : streamResponses
  const turn = (...calls: typeof draw[]) => protocol === "responses"
    ? output(...(calls.length ? calls : [answer]))
    : Response.json({ choices: [calls.length ? {
      message: { tool_calls: calls.map(({ call_id, name, arguments: args }) =>
        ({ id: call_id, type: "function", function: { name, arguments: args } })) }, finish_reason: "tool_calls",
    } : { message: { content: "继续回答" }, finish_reason: "stop" }] })
  const post = vi.fn().mockResolvedValueOnce(turn(draw, draw, { ...draw, call_id: "d2" }))
    .mockResolvedValueOnce(turn({ ...draw, call_id: "d3" })).mockResolvedValueOnce(turn())
  const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const images = { generate, edit: vi.fn() }
  const request = options({ protocol })
  const chunks = await collect(stream(request, post, vi.fn(), images))
  expect(chunks.filter(delta => delta.image)).toEqual([{ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) }])
  expect(generate).toHaveBeenCalledOnce()
  const last = post.mock.calls[2][0]
  const results = protocol === "responses"
    ? last.input.filter((item: { type: string }) => item.type === "function_call_output").map((item: { output: string }) => item.output)
    : last.messages.filter((item: { role: string }) => item.role === "tool").map((item: { content: string }) => item.content)
  expect(results).toEqual([expect.stringContaining("已生成 img1"), results[0], "本次已生成一张", "本次已生成一张"])
  const next = vi.fn().mockResolvedValueOnce(turn(draw)).mockResolvedValueOnce(turn())
  await collect(stream(request, next, vi.fn(), images))
  expect(generate).toHaveBeenCalledTimes(2)
})

test("用户明确要求多张时 count 表示本问总数，每个编号生成一张，跨轮不累加且最多四张", async () => {
  const batch = (id: number, count?: number) => ({ ...draw, call_id: "d" + id, arguments: JSON.stringify({ prompt: "方案" + id, count }) })
  for (const limit of [2, 4]) {
    const input = options({ messages: [{ role: "user", content: "画 " + limit + " 张图" }] })
    const post = vi.fn().mockResolvedValueOnce(output(batch(1, limit)))
      .mockResolvedValueOnce(output(batch(1, limit), batch(2), batch(3, limit)))
      .mockResolvedValueOnce(output(batch(4), batch(5, limit))).mockResolvedValueOnce(output(answer))
    const generate = vi.fn(async (_body: object) => Response.json({ data: [{ b64_json: png }] }))
    const result = await collect(streamResponses(input, post, undefined, { generate, edit: vi.fn() }))
    const schema = post.mock.calls[0][0].tools.find((item: { name: string }) => item.name === "generate_image")
    expect(schema.parameters.properties.count).toMatchObject({ type: "integer", minimum: 1, maximum: 4 })
    expect(schema.parameters.properties).not.toHaveProperty("n")
    expect(generate.mock.calls.map(([body]) => body)).toEqual(Array.from({ length: limit }, (_, index) => ({
      prompt: "方案" + (index + 1), model: "paint", n: 1, size: "auto", quality: "auto",
    })))
    expect(result.filter(item => item.image)).toHaveLength(limit)
    expect(post.mock.calls[1][0].input[2].output).toContain("已生成 img1")
    expect(post.mock.calls[1][0].input[2].output).toContain("还可生成 " + (limit - 1) + " 张")
    expect(post.mock.calls[1][0].tools.at(-1).parameters.properties.image_id.enum).toEqual(["img1"])
    const last = post.mock.calls[3][0].input
    expect(last.at(-1)).toMatchObject({ call_id: "d5", output: expect.stringContaining("本次已生成 " + limit + " 张") })
    expect(last[2]).toEqual(last[6])
  }
})

test("未保存的临时预览也计入生图张数，不成为可编辑图片", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })))
  const url = "https://images.example.test/preview"
  const generate = vi.fn(async () => Response.json({ data: [{ url }] }))
  const post = vi.fn().mockResolvedValueOnce(output(draw, { ...draw, call_id: "d2" })).mockResolvedValueOnce(output(answer))
  const result = await collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
  expect(generate).toHaveBeenCalledOnce()
  expect(result.filter(delta => delta.previewUrl)).toEqual([{ drawing: false, previewUrl: url }])
  expect(post.mock.calls[1][0].input.at(-1).output).toBe("本次已生成一张")
  expect(JSON.stringify(post.mock.calls)).not.toContain(url)
  for (const [body] of post.mock.calls) expect(body.tools).not.toContainEqual(expect.objectContaining({ name: "edit_image" }))
})

test("明确要求多张时第一张完成后停止，不再生成下一张或续答", async () => {
  const controller = new AbortController()
  const first = { ...draw, arguments: JSON.stringify({ prompt: "落日", count: 2 }) }
  const post = vi.fn().mockResolvedValueOnce(output(first, { ...draw, call_id: "d2" }))
  const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const reader = streamResponses(options({ signal: controller.signal }), post, undefined, { generate, edit: vi.fn() })
  expect((await reader.next()).value).toEqual({ drawing: true })
  expect((await reader.next()).value).toEqual({ drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) })
  controller.abort()
  await expect(reader.next()).rejects.toMatchObject({ name: "AbortError" })
  expect(generate).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledOnce()
})

test("再次改图使用第一次修改后的原图，改图不受本问生图限制", async () => {
  const modified = btoa("\xff\xd8\xff" + "a".repeat(20) + "\xff\xd9")
  const second = { ...edit, call_id: "e2", arguments: '{"prompt":"再加星星","image_id":"img2"}' }
  const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output(edit))
    .mockResolvedValueOnce(output(second)).mockResolvedValueOnce(output(answer))
  const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
  const editImage = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ b64_json: modified }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: png }] }))
  await collect(streamResponses(options(), post, undefined, { generate, edit: editImage }))
  expect(generate).toHaveBeenCalledOnce()
  expect(editImage).toHaveBeenCalledTimes(2)
  const updated = editImage.mock.calls[1][0].get("image") as File
  expect(updated.type).toBe("image/jpeg")
  const reader = new FileReader()
  const saved = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
  reader.readAsDataURL(updated)
  expect(await saved).toBe("data:image/jpeg;base64," + modified)
  expect(post.mock.calls[3][0].input.at(-1).output).toContain("已生成 img3")
})

test("图像接口返回 HTTP 200 错误时显示脱敏说明，无图片且无错误时沿用原提示", async () => {
  for (const [payload, message] of [
    [{ error: { message: "绘图失败 sk-private" } }, "HTTP 200 绘图失败 [已隐藏]"],
    [{ data: [] }, "图像接口没有返回图片。"],
  ] as const) {
    const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output(answer))
    const generate = async () => Response.json(payload)
    const chunks = await collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
    expect(chunks).toContainEqual({ drawing: false, activity: "图像生成不可用：" + message })
    expect(post.mock.calls[1][0].input.at(-1).output).toContain(message)
    expect(JSON.stringify(chunks) + JSON.stringify(post.mock.calls)).not.toContain("sk-private")
  }
})

const denied = { code: "image_denied", message: "图像已拒绝 sk-dummy (request id: private)" }
const responseCodes = ["200", 200, "info", "ok", "success"]
const emptyImages = [
  { name: "仅说明", payload: { message: denied.message } },
  { name: "数组缺失", payload: denied },
  { name: "空数组", payload: { data: [], ...denied } },
  { name: "项内拒绝", payload: { data: [{ error: denied }] } },
  { name: "项内说明", payload: { data: [denied] } },
  { name: "损坏的图片", payload: { data: [{ b64_json: "<html>" }], ...denied } },
  { name: "损坏的地址", payload: { data: [{ url: "bad", ...denied }] } },
  ...[{ error: denied }, { status: "failed", ...denied }, { success: false, ...denied }].flatMap((failure, index) => [
    { name: "拒绝旧图片 " + index, payload: { data: [{ ...failure, b64_json: png }] } },
    { name: "拒绝旧地址 " + index, payload: { data: [{ ...failure, url: "https://images.example.test/stale" }] } },
  ]),
  ...["incomplete", "cancelled", "canceled"].flatMap(status => [
    { name: status + " 旧图片", payload: { status, ...denied, data: [{ b64_json: png }] } },
    { name: status + " 旧地址", payload: { status, ...denied, data: [{ url: "https://images.example.test/stale" }] } },
  ]),
  { name: "失败项引用外层说明", payload: { data: [{ status: "failed", b64_json: png }], ...denied } },
  { name: "外层失败引用项内错误", payload: { status: "failed", data: [{ error: denied, b64_json: png }] } },
  { name: "外层失败引用项内说明", payload: { success: false, data: [{ ...denied, url: "https://images.example.test/stale" }] } },
  { name: "外层用量与项内说明", payload: { status: "failed", code: "info", message: "系统用量", data: [{ ...denied, b64_json: png }] } },
  { name: "项内用量与外层说明", payload: { message: denied.message, data: [{
    status: "failed", code: 200, message: "系统用量", url: "https://images.example.test/stale",
  }] } },
  ...[{ code: "ok", message: "成功" }, { code: "info", message: "计费用量" }].flatMap(meta => [
    { name: "外层失败排除旧 " + meta.code, payload: { status: "failed", ...meta, data: [{ ...denied, b64_json: png }] } },
    { name: "项内失败排除旧 " + meta.code, payload: { ...denied, data: [{ success: false, ...meta, b64_json: png }] } },
  ]),
  ...responseCodes.flatMap(code => [
    { name: "外层拒绝 " + JSON.stringify(code), payload: { status: "failed", ...denied, code, data: [{ b64_json: png }] } },
    { name: "项内错误 " + JSON.stringify(code), payload: { data: [{ error: { ...denied, code }, b64_json: png }] } },
    { name: "图片总错误优先于概述 " + JSON.stringify(code), payload: {
      message: "图像出错", error: { ...denied, code }, data: [{ b64_json: png }],
    } },
    { name: "图片项错误优先于概述 " + JSON.stringify(code), payload: { data: [{
      message: "图像出错", error: { ...denied, code }, url: "https://images.example.test/stale",
    }] } },
  ]),
]

test.each(emptyImages)("生图与编辑的「$name」均保留 HTTP 和脱敏说明，不能展示或下载已拒绝的图像", async ({ payload }) => {
  const download = vi.fn()
  vi.stubGlobal("fetch", download)
  for (const protocol of ["responses", "chat"] as const) for (const call of [draw, edit]) {
    const chat = protocol === "chat"
    const stream = chat ? streamChatCompletions : streamResponses
    const request = options({ protocol, editableImages: [{ role: "user", image }] })
    const first = chat ? Response.json({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
      { id: call.call_id, type: "function", function: { name: call.name, arguments: call.arguments } },
    ] } }] }) : output(call)
    const final = chat ? Response.json({ choices: [{ message: { content: "继续回答" } }] }) : output(answer)
    const post = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(final)
    const endpoint = vi.fn(async () => Response.json(payload))
    const chunks = await collect(stream(request, post, vi.fn(), { edit: endpoint, generate: endpoint }))
    expect(endpoint).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(2)
    expect(download).not.toHaveBeenCalled()
    expect(chunks).toEqual([
      { drawing: true }, { drawing: false, activity: "图像生成不可用：HTTP 200 图像已拒绝 [已隐藏]" }, { text: "继续回答" },
    ])
    const body = JSON.stringify(post.mock.calls[1][0])
    expect(body).toContain("HTTP 200 图像已拒绝 [已隐藏]")
    expect(body).not.toMatch(/sk-dummy|private|Invalid URL|request id|images\.example/)
  }
})

test("图片与续答携带正常状态说明，仍保留仅给图的成功响应", async () => {
  for (const code of ["ok", "200", 200]) {
    const meta = { code, message: "成功" }
    const post = vi.fn().mockResolvedValueOnce(Response.json({ ...meta, output: [draw] }))
      .mockResolvedValueOnce(Response.json({ ...meta, output: [] }))
    const generate = vi.fn(async () => Response.json({ ...meta, data: [{ ...meta, b64_json: png }] }))
    const chunks = await collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
    expect(chunks).toEqual([{ drawing: true }, { drawing: false, image, imageMeta: expect.objectContaining({ model: "paint", prompt: expect.any(String) }) }])
    expect(generate).toHaveBeenCalledOnce()
  }
})

test.each(responseCodes)("图片接口限额与说明分层时不因代码 %j 丢失原因", async code => {
  const limit = { error: { code: "insufficient_user_quota" }, code, message: "credit exhausted sk-secret" }
  for (const payload of [{ ...limit, data: [{ b64_json: png }] }, { data: [{ ...limit, b64_json: png }] }]) {
    const post = vi.fn().mockResolvedValueOnce(output(draw)).mockResolvedValueOnce(output(answer))
    const generate = vi.fn(async () => Response.json(payload))
    const chunks = await collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
    const notice = chunks.map(c => c.activity).join("")
    expect(notice).toMatch(/HTTP 200.*余额不足.*credit exhausted \[已隐藏\]/)
    expect(chunks.some(chunk => chunk.image || chunk.previewUrl)).toBe(false)
    const body = JSON.stringify(post.mock.calls[1][0])
    expect(body).toContain("credit exhausted [已隐藏]")
    expect(body + notice).not.toMatch(/sk-secret|iVBOR/)
    expect(generate).toHaveBeenCalledOnce()
  }
})

const imageLimits = ["context_length_exceeded", "insufficient_user_quota", "pre_consume_token_quota_failed"]
  .flatMap(code => ["外层", "图片项"].map(layer => ({ code, layer })))
  .flatMap(entry => [
    { ...entry, form: "内容", result: { b64_json: png } },
    { ...entry, form: "地址", result: { url: "https://images.example.test/stale" } },
  ])
test.each(imageLimits)(
  "生图和编辑的「$layer」限额 $code 阻止两协议展示、下载或回传旧图片「$form」", async ({ code, layer, result }) => {
    const download = vi.fn()
    vi.stubGlobal("fetch", download)
    const failure = { code, message: "拒绝旧结果 sk-leak (request id: private)" }
    const ok = { code: "ok", message: "成功" }
    for (const protocol of ["chat", "responses"] as const) {
      for (const call of [draw, edit]) {
        const request = options({ protocol, editableImages: [{ role: "user", image }] })
        const payload = {
          ...layer === "外层" ? failure : ok,
          data: [{ ...result, ...layer === "图片项" ? failure : ok }],
        }
        const chat = protocol === "chat"
        const stream = chat ? streamChatCompletions : streamResponses
        const first = chat ? Response.json({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
          { id: call.call_id, type: "function", function: { name: call.name, arguments: call.arguments } },
        ] } }] }) : output(call)
        const final = chat ? Response.json({ choices: [{ message: { content: "继续回答" } }] }) : output(answer)
        const post = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(final)
        const endpoint = vi.fn(async () => Response.json(payload))
        const chunks = await collect(stream(request, post, vi.fn(), { generate: endpoint, edit: endpoint }))
        expect(download).not.toHaveBeenCalled()
        expect(chunks.some(c => c.image || c.previewUrl)).toBe(false)
        expect(chunks.map(c => c.activity).join("")).toMatch(/HTTP 200.*拒绝旧结果 \[已隐藏\]/)
        const body = JSON.stringify(post.mock.calls[1][0])
        expect(body).toContain("拒绝旧结果 [已隐藏]")
        expect(body + JSON.stringify(chunks)).not.toMatch(/sk-leak|request id|private|images\.example|iVBOR/)
        expect(endpoint).toHaveBeenCalledOnce()
        expect(post).toHaveBeenCalledTimes(2)
        expect(chunks.at(-1)).toEqual({ text: "继续回答" })
      }
    }
  })

test("本问生图上限以首次有效声明为准，后续同批与跨轮的更大数量不能提额", async () => {
  for (const count of [undefined, 2]) {
    const call = (id: number, count?: number) => ({ ...draw, call_id: "g" + id, arguments: JSON.stringify({ prompt: "图" + id, count }) })
    const post = vi.fn().mockResolvedValueOnce(output({ ...draw, arguments: "{}" }, call(1, count), call(2, 4)))
      .mockResolvedValueOnce(output(call(3, 4), call(4, 4))).mockResolvedValueOnce(output(answer))
    const generate = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }))
    await collect(streamResponses(options(), post, undefined, { generate, edit: vi.fn() }))
    expect(generate).toHaveBeenCalledTimes(count ?? 1)
    const blocked = count === 2 ? "本次已生成 2 张" : "本次已生成一张"
    expect(post.mock.calls[2][0].input.at(-1).output).toBe(blocked)
  }
})

test("只有当前分支本地助手图片可用，按消息和位置区分同名图，遮罩不能写入历史或再次授权", () => {
  const other = "data:image/png;base64," + btoa(atob(png) + "AA")
  const parts = [image, other, "https://example.test/remote"].map(image => ({ type: "image" as const, filename: "同名", image }))
  const base = { createdAt: new Date(), content: parts,
    metadata: { custom: {}, unstable_annotations: [], unstable_data: [], unstable_state: null, steps: [] } }
  const messages: ThreadMessage[] = [
    { ...base, role: "assistant", id: "reply", status: { type: "complete", reason: "stop" } },
    { ...base, role: "user", id: "question", attachments: [], metadata: { custom: {} } },
  ]
  expect(branchImage(messages, "reply:0")).toBe(image)
  expect(branchImage(messages, "reply:1")).toBe(other)
  for (const id of ["question:0", "reply:2", "reply:3", "else:0"]) expect(branchImage(messages, id)).toBeUndefined()
  const mask = new Blob(["遮罩"], { type: "image/png" })
  const run = grantImageEdit("reply:1", mask)
  expect(run.custom).toHaveProperty("imageEdit", { imageId: "reply:1", mask })
  expect(JSON.stringify(run)).toBe('{"custom":{}}')
  expect(takeRevision({ custom: { imageEdit: { imageId: "reply:1", mask } } })).toBeUndefined()
  expect(takeRevision(run)).toEqual({ imageEdit: { imageId: "reply:1", mask } })
  expect(takeRevision(run)).toBeUndefined()
})

test("返回地址带本轮密钥原文或编码时不下载、不预览，正常签名仍可用", async () => {
  const { apiKey } = await login("sk-test/only:images")
  const download = vi.fn(async () => new Response(null, { status: 403 }))
  vi.stubGlobal("fetch", download)
  let url = ""
  const endpoints = { generate: vi.fn(async () => Response.json({ data: [{ url }] })), edit: vi.fn() }
  for (const key of [apiKey, encodeURIComponent(apiKey), encodeURIComponent(apiKey).replace("sk-", "%73%6B-")]) {
    url = "https://cdn.example.test/file?signature=" + key
    await expect(requestImage({ prompt: "图片" }, options(), endpoints)).rejects.toThrow("图片地址无效。")
  }
  expect(download).not.toHaveBeenCalled()
  url = "https://cdn.example.test/file?signature=a%2Fb%3D"
  await expect(requestImage({ prompt: "图片" }, options(), endpoints)).resolves.toEqual({ previewUrl: url })
  expect(download).toHaveBeenCalledTimes(1)
})

test.each(["responses", "chat"] as const)("%s SVG 格式、作者模型、返回格式不符及表单字段", async protocol => {
  const { configureSite } = await import("@/config/site")
  const data = btoa('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')
  for (const svgModel of ["", "svg-author"]) {
    configureSite({ svgModel }, "https://example.test")
    const generate = vi.fn(async (_body: object) => Response.json({ data: [{ b64_json: data }] }))
    const edit = vi.fn(async (_body: object) => Response.json({ data: [{ b64_json: png }] }))
    const tools = createToolRun(options({ protocol, editableImages: [{ image, role: "user" }] }), undefined, { generate, edit })
    const first = await collect(tools.execute([{ ...draw, arguments: JSON.stringify({ prompt: "图标", format: "svg" }) }], 1))
    expect(first.at(-1)?.image).toMatch(/^data:image\/svg\+xml/)
    expect(generate.mock.calls[0][0]).toEqual({ model: "paint", prompt: "图标", n: 1, quality: "auto", size: "auto",
      output_format: "svg", ...svgModel && { svg: { model: svgModel } } })
    const second = await collect(tools.execute([{ name: "edit_image", call_id: "e", arguments:
      JSON.stringify({ prompt: "改图", image_id: "img1", format: "svg" }) }], 2))
    expect((edit.mock.calls[0][0] as FormData).get("svg[model]")).toBe(svgModel || null)
    expect(second.at(-1)).toMatchObject({ image, activity: "渠道返回了 PNG，未返回 SVG。" })
  }
  configureSite({}, "https://example.test")
})

test.each(["temporary", "quota", "twice"])("失败当前张并按错误类型决定是否允许后续生图 %s", async kind => {
  const generate = vi.fn(async () => kind === "temporary" && generate.mock.calls.length === 2
    ? Response.json({ data: [{ b64_json: png }] })
    : Response.json({ error: { message: "拒绝", code: kind === "quota" ? "insufficient_user_quota" : "other" } }, { status: 500 }))
  const run = createToolRun(options(), undefined, { generate, edit: vi.fn() })
  const result = await collect(run.execute([1, 2, 3].map(i => ({ ...draw, call_id: "d" + i })), 1))
  expect(generate).toHaveBeenCalledTimes(kind === "quota" ? 1 : 2)
  expect(result.some(d => d.image)).toBe(kind === "temporary")
})

test("图像选项按当前模型逐项过滤，保留存储值，拒绝类型错误和额外参数", () => {
  const value = { quality: "max", format: "svg", ratio: "16:9", count: 3, resolution: "4K", model: "伪造" }
  expect(validImageOptions(value, "gpt-image-1")).toEqual({ count: 3 })
  expect(validImageOptions(value, "gpt-image-2.5")).toEqual({ count: 3, quality: "max", ratio: "16:9", resolution: "4K" })
  expect(validImageOptions(value, "gpt-image-2.6")).toEqual({ count: 3, quality: "max", format: "svg", ratio: "16:9", resolution: "4K" })
  expect(validImageOptions({ ratio: "toString", count: "8", quality: 9, resolution: "5K", format: "html" }, "custom")).toEqual({})
})

test("重新生成只接受本轮未序列化的操作，原参数和参考图来自当前分支，缺图时禁止继续", async () => {
  const run = grantImage("reply:0", { change: {} })
  expect(takeRevision(JSON.parse(JSON.stringify(run)))).toBeUndefined()
  expect(takeRevision({ custom: { imageEdit: { imageId: "reply:0", change: {} } } })).toBeUndefined()
  const grant = takeRevision(run)!.imageEdit!
  expect(takeRevision(run)).toBeUndefined()
  const first = { id: "img1", imageId: "q:a:0", image, role: "user" as const }
  const target = { id: "img2", role: "assistant" as const, imageId: "reply:0", image,
    meta: { model: "original-model", refs: ["img1"], prompt: "原提示", quality: "auto", job: "外部编号", size: "2048x2048" } }
  await expect(directImageTask(grant, [first, target], "显示文字")).resolves.toEqual({
    images: [image], refs: ["img1"], model: "original-model", originalId: first.imageId, prompt: "原提示", quality: "auto", size: "2048x2048",
  })
  await expect(directImageTask({ ...grant, change: { ratio: "16:9" } }, [first, target], "显示文字"))
    .resolves.toMatchObject({ size: "2720x1536", images: [image] })
  await expect(directImageTask(grant, [target], "文字")).rejects.toThrow(/参考图/)
  await expect(directImageTask(grant, [target, first], "文字")).rejects.toThrow(/参考图/)
  await expect(directImageTask(grant, [first], "文字")).rejects.toThrow(/原图/)
  await expect(directImageTask(grant, [{ ...target, meta: undefined }], "文字")).rejects.toThrow(/图片菜单/)
})
