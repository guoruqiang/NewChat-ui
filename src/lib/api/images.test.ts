import { expect, test, vi } from "vitest"
import { parseSite } from "@/config/site"
import type { ChatDelta, ChatRequest } from "@/lib/types"
import { previewUrls, rememberPreview } from "./image-preview"
import { streamChatCompletions } from "./chat-completions"
import { streamResponses } from "./responses"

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

test("图像编辑只接受本分支有效编号，整批参数检查先于图像请求", async () => {
  const endpoints = { generate: vi.fn(), edit: vi.fn() }
  const input = options({ editableImages: [{ role: "user", image }] })
  for (const args of [
    { prompt: "画", n: 3 }, { prompt: "画", model: "别的模型" }, { prompt: "画", size: "large" },
    { prompt: "画", quality: "hd" }, { prompt: "画", background: "blue" }, { prompt: "  " },
  ]) {
    const post = async () => output({ ...draw, arguments: JSON.stringify(args) })
    await expect(collect(streamResponses(input, post, undefined, endpoints))).rejects.toThrow(/图像参数/)
  }
  for (const image_id of ["img2", "https://unknown.example.test/photo", "../../file", image]) {
    const post = async () => output(draw, { ...edit, arguments: JSON.stringify({ prompt: "改", image_id }) })
    await expect(collect(streamResponses(input, post, undefined, endpoints))).rejects.toThrow(/编号无效/)
  }
  for (const call of [edit, draw]) {
    await expect(collect(streamResponses({ ...input, enabledTools: [] }, async () => output(call), undefined, endpoints)))
      .rejects.toThrow(/未启用/)
  }
  expect(endpoints.generate).not.toHaveBeenCalled()
  expect(endpoints.edit).not.toHaveBeenCalled()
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
