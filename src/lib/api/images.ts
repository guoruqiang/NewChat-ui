import type { ImageGrant } from "@/features/artifacts/grant"
import type { ImageRef } from "@/runtime/image-refs"
import type { ThreadMessage } from "@assistant-ui/react"
import { readEvents } from "./sse"
import { previewSlot } from "./image-preview"
import { getSession } from "./session"
import { parseUsage } from "@/features/usage/store"
import { site } from "@/config/site"
import { ApiError, type ChatDelta, type ChatRequest, type ImageMeta, type ImageOptions, type ImageTask, type Session } from "@/lib/types"
import { formats, imageLimits, imageMeta, imageTools, rasterImage, savedImage } from "@/lib/image-data"
import { imageAbility, mergeSize, ratios, resolutions, sizeOf } from "@/lib/image-options"
import { svgData } from "@/lib/svg"
import { anySignal, parseUrl } from "@/lib/compat"
import { apiError, emptyResultError, isAbortError, readToolPayload } from "./errors"
import type { FunctionCall } from "./tools"

type Usage = ChatDelta["usage"]
export type ImagePost = (body: object, signal: AbortSignal, meta: ImageMeta) => Promise<Response>
export type ImageEndpoints = {
  /** 有后端时提供，生成和编辑都改走它。 */
  job?(body: object, meta: ImageMeta, task: ImageTask): Promise<ChatDelta>
  generate: ImagePost
  edit: ImagePost
  finish?(body: object, usage?: Usage, svg?: { model: string; usage: Usage }): Promise<void> | undefined
}
type Reference = NonNullable<ChatRequest["editableImages"]>[number]
const sizes = ["auto", "1024x1024", "1536x1024", "1024x1536"]
const qualities = ["auto", "low", "medium", "high"]
function parameters(model = site?.imageModel ?? "") {
  const ability = imageAbility(model)
  return {
    size: { type: "string", enum: ability.custom
      ? ["auto", ...ratios.flatMap(ratio => resolutions.map(tier => sizeOf(ratio, tier)))] : sizes },
    quality: { type: "string", enum: ability.extended ? [...qualities, "xhigh", "max"] : qualities },
    background: { type: "string", enum: backgrounds },
    format: { type: "string", enum: formats.slice(0, ability.vector ? 5 : 3), description: "仅当用户要求 SVG、矢量图、动态 GIF 或指定格式时填写。" },
  }
}
const backgrounds = ["auto", "transparent", "opaque"]
const prompt = { type: "string", description: "直接描述要得到的画面、风格、文字和需要保留的细节。" }

const generate = {
  name: "generate_image", strict: false,
  description: "用户要求创作新图、插画、贴纸、海报或示意图时直接生成。修改已有图片用 edit_image，缺少原图先请用户上传。仅需文字、提示词、绘画建议、分析图片或查找真实照片时不要生成。每次调用只生成一张。仅当用户明确要求多张时，用 count 声明本次提问的总张数，每张分别调用，优先在同一轮用不同编号提交。完成后用一两句话回应，不要输出图片链接或重复调用。用户要 SVG 图片时用本工具，不要自己写 SVG 代码。",
  parameters: {
    type: "object", additionalProperties: false, required: ["prompt"],
    properties: {
      prompt,
      count: { type: "integer", minimum: 1, maximum: 4, description: "首次调用时声明用户明确要求的总张数，默认 1，最多 4。后续调用不能增加数量。" },
    },
  },
}

const referenceIds = { type: "array", uniqueItems: true, maxItems: 15, items: { type: "string" },
  description: "其他参考图的编号，按优先顺序填写，不重复主图。" }

export function imageFunctions(refs: Map<string, Reference>, model?: string, agent = false) {
  const fields = parameters(model)
  const list = Array.from(refs, ([id, ref]) => id + (ref.role === "user" ? "（用户上传）" : "（生成）")).slice(-20)
  const create = {
    ...generate,
    description: agent ? "创建一张新图。用户要 SVG 时设 format 为 svg，不要自己写 SVG 代码。多张用 generate_images。修改已有图片用 edit_image。" : generate.description,
    parameters: { ...generate.parameters, properties: { ...agent ? { prompt } : generate.parameters.properties, ...fields } },
  }
  const batch = {
    name: "generate_images", strict: false,
    description: "一次提交 2 至 8 张图，每项分别描述完整画面。参考图可填写 reference_ids。只重试明确失败的项目。",
    parameters: {
      type: "object", additionalProperties: false, required: ["images"],
      properties: { ...fields, images: { type: "array", minItems: 2, maxItems: 8, items: {
        type: "object", additionalProperties: false, required: ["prompt"], properties: { prompt, reference_ids: referenceIds },
      } } },
    },
  }
  const available = agent ? [create, batch] : [create]
  if (!refs.size) return available
  return [...available, {
    name: "edit_image", strict: false,
    description: "仅在用户要求修改现有图片时调用。按先后顺序可选：" + list.join("、") +
      "。用 image_id 指定原图，保留未要求修改的内容及透明背景。仅分析图片时不要调用。成功后简短回应。",
    parameters: {
      type: "object", additionalProperties: false, required: ["prompt", "image_id"],
      properties: { prompt, ...fields, reference_ids: referenceIds,
        image_id: { type: "string", ...refs.size > 20 ? { pattern: "^img[1-9][0-9]*$" } : { enum: [...refs.keys()] } } },
    },
  }]
}

export function applyImageOptions(task: ImageTask, selected: ImageOptions = {}): ImageTask {
  const format = selected.format ?? task.format ?? (task.images?.[0]?.startsWith("data:image/svg+xml;") ? "svg" : undefined)
  const gif = format === "gif" ? { frameCount: selected.frameCount ?? 9, frameDuration: selected.frameDuration ?? 200 } : {}
  return { ...task, format, ...gif, quality: selected.quality ?? task.quality, size: mergeSize(task.size, selected),
    background: format === "jpeg" && task.background === "transparent" ? undefined : task.background }
}

export function imageTasks(call: FunctionCall, refs: Map<string, Reference>, options: ChatRequest): ImageTask[] | undefined {
  if (call.namespace || !imageTools.includes(call.name ?? "")) return
  const invalid = new ApiError("server", "图像参数或图片编号无效，请重新指定图片和要求。")
  let args
  try { args = JSON.parse(call.arguments ?? "") } catch { throw invalid }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw invalid
  const { size, quality, background, format, count = 1 } = args
  const fields = parameters(options.imageModel)
  if (Object.entries(fields).some(([key, field]) => args[key] !== undefined &&
    !(field.enum as string[]).includes(args[key])) || format === "jpeg" && background === "transparent" && !options.imageOptions?.format) throw invalid
  const extra = Object.keys(args).filter(k => k !== "prompt" && !Object.hasOwn(fields, k))
  function item(text: unknown, additional: unknown = [], primary?: unknown) {
    if (typeof text !== "string" || !text.trim() || !Array.isArray(additional) || additional.length > 15) throw invalid
    const ids = primary === undefined ? additional : [primary, ...additional]
    if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !refs.has(id))) throw invalid
    const images = ids.map(id => refs.get(id)!.image)
    const task = images.length
      ? { prompt: text, images, refs: ids, size, quality, background, format }
      : { prompt: text, size: size ?? "auto", quality: quality ?? "auto", background, count, format }
    return applyImageOptions(task, options.imageOptions)
  }
  if (call.name === "generate_images") {
    if (!options.imageAgent || args.prompt !== undefined || extra.some(k => k !== "images") ||
      !Array.isArray(args.images) || args.images.length < 2 || args.images.length > 8) throw invalid
    return args.images.map((image: Record<string, unknown>) => {
      if (!image || Object.keys(image).some(k => k !== "prompt" && k !== "reference_ids")) throw invalid
      return item(image.prompt, image.reference_ids)
    })
  }
  if (call.name === "edit_image") {
    if (!args.image_id || extra.some(k => k !== "image_id" && k !== "reference_ids")) throw invalid
    return [item(args.prompt, args.reference_ids, args.image_id)]
  }
  if (extra.some(k => k !== "count" || options.imageAgent) || !Number.isInteger(count) || count < 1 || count > 4) throw invalid
  return [item(args.prompt)]
}

// 图片的 id 可空，消息号和该消息内的位置能区分同名图片，也能在分支变更后撤销选择。
export function branchImage(messages: readonly ThreadMessage[], imageId: string) {
  const pos = imageId.lastIndexOf(":")
  const message = messages.find(m => m.id === imageId.slice(0, pos))
  const part = message?.content[Number(imageId.slice(pos + 1))]
  if (message?.role === "assistant" && part?.type === "image" && savedImage.test(part.image))
    return part.image
}

// 只接受本次操作的一次性授权。重新从当前分支取图及参数，不能用备份传入请求体。
export async function directImageTask(grant: ImageGrant, refs: ImageRef[], prompt: string): Promise<ImageTask> {
  const target = refs.find(ref => ref.imageId === grant.imageId && ref.role === "assistant")
  if (!target) throw new ApiError("server", "原图已不在当前对话分支，请重新选择。")
  if (grant.mask && !target.image.startsWith("data:image/gif;")) {
    return { images: [target.image], mask: grant.mask, prompt, refs: [target.id],
      originalId: target.imageId, region: grant.region, format: target.image.startsWith("data:image/svg+xml;") ? "png" : undefined }
  }
  const meta = imageMeta(target.meta)
  if (!grant.change || !meta) throw new ApiError("server", "请从图片菜单重新选择操作。")
  const { ratio } = grant.change
  if (ratio) {
    if (!ratios.includes(ratio)) throw new ApiError("server", "请从图片菜单重新选择操作。")
    meta.size = mergeSize(meta.size, { ratio })
    if (!meta.refs?.length) meta.refs = [target.id]
  }
  if (!meta.refs?.length) return meta
  const sources = meta.refs.map(id => {
    const source = refs.find(ref => ref.id === id)
    if (!source || refs.indexOf(source) > refs.indexOf(target) || source === target && target.meta?.refs?.length)
      throw new ApiError("server", "参考图已不在当前分支。")
    return source
  })
  const mask = meta.region ? await (await import("../image-canvas")).regionMask(sources[0].image, meta.region) : undefined
  return { ...meta, images: sources.map(ref => ref.image), mask, originalId: sources[0].imageId }
}

async function editBody(images: string[], fields: Record<string, string>, mask?: Blob) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  for (let image of images) {
    if (!savedImage.test(image)) throw new Error("无法读取原图。")
    if (!rasterImage.test(image)) image = await (await import("@/lib/image-canvas")).rasterize(image)
    const type = image.slice(5, image.indexOf(";"))
    const bytes = Uint8Array.from(atob(image.split(",")[1]), ch => ch.charCodeAt(0))
    body.append(images.length === 1 ? "image" : "image[]", new Blob([bytes], { type }), "image." + type.slice(6))
  }
  if (mask) body.append("mask", mask, "mask.png")
  return body
}

export function localImage(data: string, key?: string) {
  const invalid = new Error("图像格式无效。")
  if (data.length < 24 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) throw invalid
  const header = atob(data.slice(0, 16))
  const end = atob(data.slice(Math.floor((data.length - 16) / 4) * 4))
  const type = data.startsWith("iVBORw0KGgo") && end.endsWith("IEND\xaeB\x60\x82") ? "png" :
    data.startsWith("/9j/") && end.endsWith("\xff\xd9") ? "jpeg" :
    header.startsWith("RIFF") && header.endsWith("WEBP") ? "webp" : null
  if (!type) {
    if (/^GIF8[79]a/.test(header) && end.endsWith(";")) return "data:image/gif;base64," + data
    try { return svgData(data, key) } catch { throw invalid }
  }
  return "data:image/" + type + ";base64," + data
}

async function download(url: string, signal: AbortSignal, key?: string) {
  // 返回地址可能在独立的 CDN，绝不复用 New API 请求头。
  const res = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" })
  if (!res.ok) throw new Error("图片下载失败。")
  const blob = await res.blob()
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return localImage(data, key)
}

async function readImageStream(response: Response, signal: AbortSignal, key?: string, message?: string) {
  const update = previewSlot(getSession(), message)
  try {
    for await (const frame of readEvents(response.body!, signal, response.status)) {
      if (frame.error || frame.type === "error" || frame.status === "failed") throw apiError(frame, response.status)
      if (frame.type === "image_generation.partial_image" || frame.type === "image_edit.partial_image") {
        if (typeof frame.b64_json === "string" && update) {
          try { update(localImage(frame.b64_json, key)) } catch { /* 损坏的预览帧不应丢掉最终图 */ }
        }
      } else if (frame.type === "image_generation.completed" || frame.type === "image_edit.completed") {
        return { data: [frame], usage: frame.usage, svg_usage: undefined }
      }
    }
    signal.throwIfAborted()
    throw new ApiError("server", "图像流已结束，未收到最终图片。", response.status)
  } finally { update?.() }
}

export async function parseImage(response: Response, signal: AbortSignal, key?: string, message?: string) {
  const stream = response.ok && response.body && /^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")
  const payload = stream ? await readImageStream(response, signal, key, message) : await readToolPayload(response, "image")
  const usage = parseUsage(payload?.usage)
  const svg = typeof payload?.svg_usage?.model === "string"
    ? { model: payload.svg_usage.model as string, usage: parseUsage(payload.svg_usage.usage ?? payload.svg_usage) } : undefined
  const item = Array.isArray(payload?.data) ? payload.data[0] : undefined
  let url: URL
  try {
    if (typeof item?.b64_json === "string" && item.b64_json) return { image: localImage(item.b64_json, key), usage, svg }
    if (typeof item?.url !== "string" || !item.url) throw new Error("图像接口没有返回图片。")
    const parsed = parseUrl(item.url)
    if (!parsed || key && (item.url.includes(key) || decodeURIComponent(item.url).includes(key)))
      throw new Error("图片地址无效。")
    url = parsed
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.username || url.password || (url.protocol !== "https:" && !local)) throw new Error("图片地址无效。")
  } catch (error) {
    throw emptyResultError(response.status, item, payload) ?? error
  }
  signal.throwIfAborted()
  try {
    return { image: await download(url.href, signal, key), usage, svg }
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error
    return { previewUrl: url.href, usage, svg }
  }
}

export function imageResult(result: Awaited<ReturnType<typeof parseImage>>, meta: ImageMeta): ChatDelta {
  const { image, previewUrl, usage } = result
  if (!image) return { previewUrl, usage }
  const actual = image.slice(11, image.indexOf(";")).split("+")[0]
  const activity = meta.format && meta.format !== actual
    ? "渠道返回了 " + actual.toUpperCase() + "，未返回 " + meta.format.toUpperCase() + "。" : undefined
  return { image, usage, imageMeta: meta, ...activity && { activity } }
}

export async function restoreRegion(delta: ChatDelta, original?: string, mask?: Blob) {
  if (!delta.image || !original || (!mask && !delta.imageMeta?.region)) return delta
  try {
    const { keepOutside, regionMask } = await import("../image-canvas")
    const url = URL.createObjectURL(mask ?? await regionMask(original, delta.imageMeta!.region!))
    try {
      const image = await keepOutside(original, delta.image, url)
      if (image) delta.image = image
    } finally { URL.revokeObjectURL(url) }
  } catch { /* 解码失败时仍交付已经收到的结果 */ }
  return delta
}

const noStream = new WeakMap<Session, Set<string>>()

export async function requestImage(task: ImageTask, options: ChatRequest, endpoints?: ImageEndpoints): Promise<ChatDelta> {
  if (!endpoints) throw new Error("缺少图像接口。")
  const session = getSession()
  const model = task.model ?? options.imageModel ?? site.imageModel
  const stream = !!options.imagePreview && task.format !== "svg" && task.format !== "gif" &&
    !(session && noStream.get(session)?.has(model))
  try {
    return await sendImage(task, options, endpoints, model, stream)
  } catch (error) {
    // 只在上游明确拒绝流式请求后重试。断网、500 和没有终帧的流均不重投。
    if (!stream || !(error instanceof ApiError) || (error.status !== 400 && error.status !== 422) ||
        options.signal.aborted || getSession() !== session || options.allowImage?.() === false) throw error
    const budget = options.imageBudget
    if (budget) {
      if (budget.requests >= imageLimits.imageRequests) throw error
      budget.requests++
      if (task.callId) options.imageProgress?.(task.callId)
    }
    const result = await sendImage(task, options, endpoints, model, false)
    if (session) noStream.set(session, (noStream.get(session) ?? new Set<string>()).add(model))
    return result
  }
}

async function sendImage(task: ImageTask, options: ChatRequest, endpoints: ImageEndpoints, model: string, stream: boolean): Promise<ChatDelta> {
  const key = getSession()?.apiKey
  const { prompt, size, quality, background, format, images, mask } = task
  const meta = imageMeta({ ...task, model }, key)
  if (!meta) throw new Error("图像参数或图片编号无效，请重新指定图片和要求。")
  const fields = { model, prompt, ...size && { size }, ...quality && { quality }, ...background && { background },
    ...format && { output_format: format } }
  const author = format === "svg" && site?.svgModel
  const animation = format === "gif" ? { frame_count: meta.frameCount ?? 9, frame_duration_ms: meta.frameDuration ?? 200 } : undefined
  const body = images?.length
    ? await editBody(images, { ...fields, ...author && { "svg[model]": author },
        ...animation && { frame_count: String(animation.frame_count), frame_duration_ms: String(animation.frame_duration_ms) },
        ...stream && { stream: "true", partial_images: "2" } }, mask)
    : { ...fields, n: 1, ...author && { svg: { model: author } }, ...animation, ...stream && { stream: true, partial_images: 2 } }
  // 有后端时按编号暂存，断线或关闭页面后仍能取回，也不受本页的等待时限影响。
  if (endpoints.job) return endpoints.job(body, meta, task)
  const timeout = AbortSignal.timeout(600_000)
  const signal = anySignal([options.signal, timeout])
  let result
  try {
    signal.throwIfAborted()
    const response = await (images?.length ? endpoints.edit : endpoints.generate)(body, signal, meta)
    result = await parseImage(response, signal, key, stream ? options.imageMessageId ?? options.reply?.messageId : undefined)
    signal.throwIfAborted()
    return await restoreRegion(imageResult(result, meta), images?.[0], mask)
  } catch (error) {
    if (timeout.aborted && !options.signal.aborted) {
      throw new ApiError("network", "图像生成超过 10 分钟，已停止等待。渠道可能仍会计费。")
    }
    throw error
  } finally {
    await endpoints.finish?.(body, result?.usage, result?.svg)
  }
}
