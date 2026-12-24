import { expect, test, vi } from "vitest"
import { deferred, call } from "@/test/tasks"
import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import { applyImageOptions, imageTasks, type ImageEndpoints } from "./images"
import { createToolRun, pool } from "./tools"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const good = () => Response.json({ data: [{ b64_json: png }] })
const batch = (n: number) => call("generate_images", "many", { images: Array.from({ length: n }, (_, i) => ({ prompt: "景" + (i + 1) })) })
const options = (changes: Partial<ChatRequest> = {}): ChatRequest => ({ signal: new AbortController().signal,
  enabledTools: ["image_generation"], model: "test", imageAgent: true, messages: [], ...changes })

async function run(opts: ChatRequest, endpoints: ImageEndpoints, n = 5) {
  const tools = createToolRun(opts, undefined, endpoints)
  const gen = tools.execute([batch(n)], 1)
  const chunks: ChatDelta[] = []
  for (;;) {
    const next = await gen.next()
    if (next.done) return { chunks, result: JSON.parse(next.value[0].output), ok: tools.succeeded("many") }
    chunks.push(next.value)
  }
}

test("空列表没有请求，三路并发且显示与图片编号按完成顺序，第二张失败单列原因", async () => {
  for await (const _ of pool([], 3, vi.fn())) throw new Error("空列表不应产生结果")
  const replies = Array.from({ length: 5 }, () => deferred<Response>())
  let running = 0, peak = 0, requests = 0
  const generate = vi.fn(async () => {
    peak = Math.max(peak, ++running)
    try { return await replies[requests++].promise }
    finally { running-- }
  })
  const budget = { requests: 0, images: 0, created: 0 }
  const pending = run(options({ imageBudget: budget }), { generate, edit: vi.fn() })
  await vi.waitFor(() => expect(requests).toBe(3))
  replies[2].resolve(good())
  await vi.waitFor(() => expect(requests).toBe(4))
  replies[1].reject(new ApiError("rate", "请求限流", 429, "服务忙 sk-untrusted"))
  await vi.waitFor(() => expect(requests).toBe(5))
  replies[4].resolve(good())
  await vi.waitFor(() => expect(budget.images).toBe(2))
  replies[3].resolve(good())
  replies[0].resolve(good())
  const { result, chunks, ok } = await pending
  expect(ok).toBe(true)
  expect(peak).toBe(3)
  expect(budget).toEqual({ requests: 5, images: 4, created: 4 })
  expect(chunks.flatMap(d => d.image ? [d.imageMeta?.prompt] : [])).toEqual(["景3", "景5", "景4", "景1"])
  expect(result.map((row: { image_id?: string }) => row.image_id)).toEqual(["img4", undefined, "img1", "img3", "img2"])
  expect(result[1]).toMatchObject({ index: 2, error: expect.stringMatching(/HTTP 429.*服务忙/) })
  expect(JSON.stringify(result)).not.toContain("sk-untrusted")
})

test.each(["quota", "cancel", "auth"])("并发遇到 %s 不再发新请求，等待已经提交的结束", async reason => {
  const controller = new AbortController()
  const finish = deferred<Response>()
  const fail = deferred()
  const generate = vi.fn(async () => { await finish.promise; return good() }).mockImplementationOnce(() => finish.promise)
    .mockImplementationOnce(async () => {
      await fail.promise
      if (reason === "cancel") controller.abort()
      throw reason === "cancel" ? controller.signal.reason : new ApiError(reason === "auth" ? "auth" : "quota", reason)
    })
  const pending = run(options({ signal: controller.signal }), { generate, edit: vi.fn() }, 8)
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(3))
  fail.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  finish.resolve(good())
  if (reason === "quota") {
    const { chunks, result } = await pending
    expect(chunks.filter(d => d.image)).toHaveLength(2)
    expect(result[1].error).toContain("quota")
  } else await expect(pending).rejects.toMatchObject(reason === "auth" ? { kind: "auth" } : { name: "AbortError" })
  expect(generate).toHaveBeenCalledTimes(3)
})

test.each([[0, 0, 2, 2], [6, 7, 8, 2], [3, 11, 8, 1]])("从已成功 %i 张和已发 %i 次继续，用户张数 %i", async (images, requests, count, left) => {
  const generate = vi.fn(async () => good())
  const budget = { images, requests, created: images }
  const { result } = await run(options({ imageBudget: budget, imageOptions: { count } }), { generate, edit: vi.fn() }, 8)
  expect(generate).toHaveBeenCalledTimes(left)
  expect(budget.requests).toBe(requests + left)
  expect(budget.images).toBe(images + left)
  expect(result[left].error).toContain("本问上限")
})

test("多参考图保留主图顺序，限制非本次附件；不接受重复、超量、越界或伪造的参数", () => {
  const ref = { image: "data:image/png;base64," + png, role: "assistant" as const }
  const refs = new Map([["img1", ref], ["img2", { ...ref, image: "data:image/svg+xml;base64,YQ==" }]])
  const args = { prompt: "参考", image_id: "img2", reference_ids: ["img1"], quality: "high" }
  const edit = (values: object) => imageTasks(call("edit_image", "e", { ...args, ...values }), refs, options())
  expect(edit({})).toMatchObject([{ refs: ["img2", "img1"], format: "svg", quality: "high" }])
  for (const values of [{ reference_ids: ["img2"] }, { reference_ids: ["img9"] }, { reference_ids: "img1" }, { url: "x" }]) {
    expect(() => edit(values)).toThrow("图像参数")
  }
  for (const count of [1, 9]) expect(() => imageTasks(batch(count), refs, options())).toThrow("图像参数")
  expect(() => imageTasks(batch(3), refs, options({ imageAgent: false }))).toThrow("图像参数")
  expect(() => imageTasks(call("generate_image", "x", { count: 2, prompt: "x" }), refs, options())).toThrow("图像参数")
  const tools = createToolRun(options({ editableImages: [ref, { ...ref, current: true }], attachmentsOnly: () => true }))
  const schema = JSON.stringify(tools.parameters())
  expect(schema).not.toContain("img1")
  expect(schema).toContain("img2")
})

test("用户选择优先，JPEG 移除透明背景，改图缺省不添加参数", () => {
  const task = { prompt: "蓝色", format: "png" as const, size: "1536x1024", background: "transparent", quality: "low" }
  expect(applyImageOptions(task, { format: "jpeg", quality: "high", resolution: "4K" })).toMatchObject({
    format: "jpeg", quality: "high", background: undefined, size: "3520x2352",
  })
  expect(applyImageOptions(task, { ratio: "9:16" }).size).toBe("928x1664")
  expect(JSON.stringify(applyImageOptions({ prompt: "改" }))).toBe('{"prompt":"改"}')
})
