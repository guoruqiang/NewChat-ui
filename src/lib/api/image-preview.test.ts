import { expect, test, vi } from "vitest"
import { login, sse } from "@/test/chat"
import { validImageOptions } from "@/lib/image-options"
import type { ChatRequest } from "@/lib/types"
import { imagePreviews, previewSlot } from "./image-preview"
import { applyImageOptions, imageTasks, parseImage, requestImage } from "./images"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const url = "data:image/png;base64," + png
const gif = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
const partial = { type: "image_generation.partial_image", b64_json: png }
const completed = { type: "image_generation.completed", b64_json: png, usage: { input_tokens: 2, output_tokens: 6 } }
const headers = { "content-type": "text/event-stream; charset=utf-8" }
const stream = (frames: object[]) => new Response(sse(frames), { headers })
const task = { prompt: "画图" }
const options = (extra: Partial<ChatRequest> = {}): ChatRequest => ({
  signal: new AbortController().signal, model: "model", imageModel: "draw", imagePreview: true, messages: [], ...extra,
})
const success = () => Response.json({ data: [{ b64_json: png }] })
const denied = (status: number, message = "stream 不可用") => Response.json({ error: { message } }, { status })

test("预览按账号、消息和请求分开，更新时不打乱顺序，结束后释放", async () => {
  const session = await login()
  const a = previewSlot(session, "one")!, b = previewSlot(session, "one")!
  b("second")
  a("first")
  a("new")
  expect(imagePreviews(session, "one")?.map(f => f.image)).toEqual(["new", "second"])
  expect(imagePreviews(session, "two")).toBeUndefined()
  expect(imagePreviews({ ...session }, "one")).toBeUndefined()
  b()
  expect(imagePreviews(session, "one")).toHaveLength(1)
  a()
  expect(imagePreviews(session, "one")).toBeUndefined()
})

test.each(["image_generation", "image_edit"])("解析 %s 跨块事件，仅最终图交给历史和用量", async type => {
  const session = await login()
  const consumer = new TransformStream<Uint8Array, Uint8Array>()
  const writer = consumer.writable.getWriter()
  const controller = new AbortController()
  const read = parseImage(new Response(consumer.readable, { headers }), controller.signal, session.apiKey, "id")
  const emit = (text: string) => writer.write(new TextEncoder().encode(text))
  const line = "data: " + JSON.stringify({ ...partial, type: type + ".partial_image" }) + "\n\n"
  await emit(line.slice(0, 67))
  await emit(line.slice(67))
  await vi.waitFor(() => expect(imagePreviews(session, "id")?.[0]?.image).toBe(url))
  await emit("data: " + JSON.stringify({ ...completed, type: type + ".completed" }) + "\n\n")
  await expect(read).resolves.toMatchObject({ image: url, usage: { input: 2, output: 6 } })
  expect(imagePreviews(session, "id")).toBeUndefined()
})

test("没有最终图时报错，流内错误保留上游说明并隐藏密钥，停止不冒充失败", async () => {
  const session = await login()
  const signal = options().signal
  await expect(parseImage(stream([partial]), signal, undefined, "id")).rejects.toThrow("未收到最终图片")
  await expect(parseImage(stream([partial, { error: { message: "渠道拒绝 sk-secret" } }, completed]), signal, undefined, "id"))
    .rejects.toMatchObject({ serverMessage: "渠道拒绝 [已隐藏]", status: 200 })
  const controller = new AbortController()
  const reading = parseImage(stream([partial, completed]), controller.signal, undefined, "id")
  controller.abort()
  await expect(reading).rejects.toMatchObject({ name: "AbortError" })
  expect(imagePreviews(session, "id")).toBeUndefined()
})

test.each([400, 422])("流式参数被拒绝 %i，重试一次并仅在本次登录的同一模型停用", async status => {
  await login()
  const generate = vi.fn(async (_body: object) => success()).mockResolvedValueOnce(denied(status))
  const finish = vi.fn()
  const budget = { requests: 1, images: 0, created: 0 }
  const endpoints = { generate, edit: vi.fn(), finish }
  const call = (model = "draw") => requestImage(task, options({ imageBudget: budget, imageModel: model }), endpoints)
  expect((await call()).image).toBe(url)
  expect(budget.requests).toBe(2)
  await call()
  await call("other")
  await login("sk-second")
  await call()
  const plain = { ...task, n: 1, model: "draw" }
  const expected = { ...plain, stream: true, partial_images: 2 }
  expect(generate.mock.calls.map(([body]) => body)).toEqual([expected, plain, plain, { ...expected, model: "other" }, expected])
  expect(finish).toHaveBeenCalledTimes(5)
})

test("重试失败显示第二次原因，不保存错误结论，不重试 500、取消或已到 12 次的请求", async () => {
  await login()
  const generate = vi.fn(async (_body: object) => success())
    .mockResolvedValueOnce(denied(400)).mockResolvedValueOnce(denied(422, "不支持画图"))
    .mockResolvedValueOnce(denied(500, "内部错误")).mockResolvedValueOnce(denied(400))
  const run = (n = 1) => requestImage(task, options({ imageBudget: { images: 0, requests: n, created: 0 } }), { generate, edit: vi.fn() })
  await expect(run()).rejects.toMatchObject({ serverMessage: "不支持画图" })
  await expect(run()).rejects.toMatchObject({ status: 500 })
  await expect(run(12)).rejects.toMatchObject({ status: 400 })
  expect(generate).toHaveBeenCalledTimes(4)
  expect(generate.mock.calls[2][0]).toHaveProperty("stream", true)
  const controller = new AbortController()
  const abort = vi.fn(async () => { controller.abort(); return denied(400) })
  await expect(requestImage(task, options({ signal: controller.signal }), { generate: abort, edit: vi.fn() })).rejects.toThrow()
  expect(abort).toHaveBeenCalledTimes(1)
})

test("正常流、直接返回 JSON、用户关闭和 SVG、GIF 不带流式参数", async () => {
  await login()
  const generate = vi.fn(async (_body: object) => success()).mockResolvedValueOnce(stream([partial, completed]))
  const edit = vi.fn(async (_body: object) => Response.json({ data: [{ b64_json: gif }] }))
  const endpoints = { generate, edit }
  expect((await requestImage(task, options(), endpoints)).usage?.output).toBe(6)
  expect((await requestImage(task, options(), endpoints)).image).toBe(url)
  await requestImage(task, options({ imagePreview: false }), endpoints)
  await requestImage({ ...task, format: "svg" }, options(), endpoints)
  await requestImage({ ...task, format: "gif" }, options(), endpoints)
  for (const [body] of generate.mock.calls.slice(2)) {
    expect(body).not.toHaveProperty("stream")
    expect(body).not.toHaveProperty("partial_images")
  }
  expect(generate.mock.calls[4][0]).toMatchObject({ frame_count: 9, frame_duration_ms: 200, output_format: "gif" })
  const result = await requestImage({ ...task, format: "gif", frameCount: 16, frameDuration: 120, images: [url] }, options(), endpoints)
  expect(result.image).toBe("data:image/gif;base64," + gif)
  expect(Object.fromEntries(edit.mock.calls[0][0] as FormData)).toEqual({
    prompt: task.prompt, image: expect.any(Blob), model: "draw", frame_count: "16", frame_duration_ms: "120", output_format: "gif",
  })
})

test("GIF 只对支持的模型声明，帧数时长逐项校验，换格式移除专属参数", () => {
  const model = "gpt-image-2.6"
  for (const frameCount of [0, 1, 2.5, 17, "9"]) {
    expect(validImageOptions({ format: "gif", frameCount, frameDuration: 19 }, model)).toEqual({ format: "gif", frameCount: 9, frameDuration: 200 })
  }
  for (const frameDuration of [30.5, 35, 0, 2010]) expect(validImageOptions({ format: "gif", frameDuration }, model).frameDuration).toBe(200)
  expect(validImageOptions({ format: "gif", frameCount: 2, frameDuration: 20 }, "gpt-image-2")).toEqual({})
  expect(validImageOptions({ format: "png", frameCount: 8, frameDuration: 2000 }, model)).toEqual({ format: "png" })
  const call = { name: "generate_image", arguments: JSON.stringify({ ...task, format: "gif" }) }
  expect(() => imageTasks(call, new Map(), options({ imageModel: "gpt-image-2" }))).toThrow("图像参数")
  expect(imageTasks(call, new Map(), options({ imageModel: model }))![0]).toMatchObject({ format: "gif", frameCount: 9 })
  expect(applyImageOptions({ ...task, format: "gif" }, { format: "png" })).not.toHaveProperty("frameCount")
})
