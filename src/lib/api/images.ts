import type { ThreadMessage } from "@assistant-ui/react"
import { getSession } from "./session"
import { parseUsage } from "@/features/usage/store"
import { site } from "@/config/site"
import { ApiError, type ChatRequest } from "@/lib/types"
import { parseUrl } from "@/lib/compat"
import { emptyResultError, isAbortError, readToolPayload } from "./errors"
import type { FunctionCall, Post } from "./tools"

export type ImageEndpoints = { generate: Post; edit: Post; finish?: (usage: ReturnType<typeof parseUsage>) => Promise<void> | undefined }
type Reference = NonNullable<ChatRequest["editableImages"]>[number]
type ImageTask = { prompt: string; image?: string; size?: string; quality?: string; background?: string; count?: number }
const sizes = ["auto", "1024x1024", "1536x1024", "1024x1536"]
const qualities = ["auto", "low", "medium", "high"]
const backgrounds = ["auto", "transparent", "opaque"]
const prompt = { type: "string", description: "直接描述要得到的画面、风格、文字和需要保留的细节。" }

const generate = {
  name: "generate_image", strict: false,
  description: "用户要求创作新图、插画、贴纸、海报或示意图时直接生成。修改已有图片用 edit_image，缺少原图先请用户上传。仅需文字、提示词、绘画建议、分析图片或查找真实照片时不要生成。每次调用只生成一张。仅当用户明确要求多张时，用 count 声明本次提问的总张数，每张分别调用，优先在同一轮用不同编号提交。完成后用一两句话回应，不要输出图片链接或重复调用。",
  parameters: {
    type: "object", additionalProperties: false, required: ["prompt"],
    properties: {
      prompt, size: { type: "string", enum: sizes }, quality: { type: "string", enum: qualities },
      background: { type: "string", enum: backgrounds },
      count: { type: "integer", minimum: 1, maximum: 4, description: "首次调用时声明用户明确要求的总张数，默认 1，最多 4。后续调用不能增加数量。" },
    },
  },
}

export function imageFunctions(refs: Map<string, Reference>) {
  if (!refs.size) return [generate]
  const list = Array.from(refs, ([id, ref]) => id + (ref.role === "user" ? "（用户上传）" : "（生成）"))
  return [generate, {
    name: "edit_image", strict: false,
    description: "仅在用户要求修改现有图片时调用。按先后顺序可选：" + list.join("、") +
      "。用 image_id 指定原图，保留未要求修改的内容及透明背景。仅分析图片时不要调用。成功后简短回应。",
    parameters: {
      type: "object", additionalProperties: false, required: ["prompt", "image_id"],
      properties: { prompt, image_id: { type: "string", enum: [...refs.keys()] } },
    },
  }]
}

export function imageTask(call: FunctionCall, refs: Map<string, Reference>): ImageTask | undefined {
  if (call.namespace || (call.name !== generate.name && call.name !== "edit_image")) return
  const invalid = new ApiError("server", "图像参数或图片编号无效，请重新指定图片和要求。")
  let args
  try { args = JSON.parse(call.arguments ?? "") } catch { throw invalid }
  if (typeof args?.prompt !== "string" || !args.prompt.trim()) throw invalid
  const { prompt, size = "auto", quality = "auto", background, count = 1 } = args
  if (call.name === "edit_image") {
    const ref = refs.get(args.image_id)
    if (!ref || Object.keys(args).some(k => k !== "image_id" && k !== "prompt")) throw invalid
    return { prompt, image: ref.image }
  }
  if (Object.keys(args).some(k => !Object.hasOwn(generate.parameters.properties, k)) ||
      !Number.isInteger(count) || count < 1 || count > 4 ||
      !sizes.includes(size) || !qualities.includes(quality) ||
      (background !== undefined && !backgrounds.includes(background))) throw invalid
  return { prompt, size, quality, background, count }
}

// 图片的 id 可空，消息号和该消息内的位置能区分同名图片，也能在分支变更后撤销选择。
export function branchImage(messages: readonly ThreadMessage[], imageId: string) {
  const pos = imageId.lastIndexOf(":")
  const message = messages.find(m => m.id === imageId.slice(0, pos))
  const part = message?.content[Number(imageId.slice(pos + 1))]
  if (message?.role === "assistant" && part?.type === "image" && /^data:image\/(png|jpeg|webp);base64,/.test(part.image))
    return part.image
}

function editBody(model: string, prompt: string, image: string, mask?: Blob) {
  const parts = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+=*)$/.exec(image)
  if (!parts) throw new Error("无法读取原图。")
  const raw = atob(parts[2])
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const body = new FormData()
  body.append("model", model)
  body.append("prompt", prompt)
  body.append("image", new Blob([bytes], { type: "image/" + parts[1] }), "image." + parts[1])
  if (mask) body.append("mask", mask, "mask.png")
  return body
}

function localImage(data: string) {
  const invalid = new Error("图像格式无效。")
  if (data.length < 24 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) throw invalid
  const header = atob(data.slice(0, 16))
  const end = atob(data.slice(Math.floor((data.length - 16) / 4) * 4))
  const type = data.startsWith("iVBORw0KGgo") && end.endsWith("IEND\xaeB\x60\x82") ? "png" :
    data.startsWith("/9j/") && end.endsWith("\xff\xd9") ? "jpeg" :
    header.startsWith("RIFF") && header.endsWith("WEBP") ? "webp" : null
  if (!type) throw invalid
  return "data:image/" + type + ";base64," + data
}

async function download(url: string, signal: AbortSignal) {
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
  return localImage(data)
}

export async function requestImage(task: ImageTask, options: ChatRequest, endpoints?: ImageEndpoints) {
  if (!endpoints) throw new Error("缺少图像接口。")
  const key = getSession()?.apiKey
  const { signal, imageModel: model = site.imageModel } = options
  const { image, count: _count, ...params } = task
  let response, payload, usage
  try {
    response = image
      ? await endpoints.edit(editBody(model, task.prompt, image, options.imageEdit?.mask))
      : await endpoints.generate({ model, ...params, n: 1 })
    payload = await readToolPayload(response, "image")
    usage = parseUsage(payload?.usage)
  } finally {
    // 工作模式在任务内消费图像增量，直接随请求结算，不依赖增量传回聊天层。
    await endpoints.finish?.(usage)
  }
  const item = Array.isArray(payload?.data) ? payload.data[0] : undefined
  let url: URL
  try {
    if (typeof item?.b64_json === "string" && item.b64_json) return { image: localImage(item.b64_json), usage }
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
    return { image: await download(url.href, signal), usage }
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error
    return { previewUrl: url.href, usage }
  }
}
