import type { ChatDelta, ImageFormat, ImageMeta } from "./types"
import { redactCredentials } from "@/runtime/tasks/redact"

export const rasterImage = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/
export const savedImage = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/
export const imageLimits = { images: 8, imageRequests: 12, imageParallel: 3 } as const
export const imageTools = ["generate_image", "edit_image", "generate_images"]
export const formats: ImageFormat[] = ["png", "jpeg", "webp", "svg", "gif"]

// 备份只恢复生成参数。中继编号、遮罩、授权、原图字节不能由导入内容提供。
export function imageMeta(value: unknown, key?: string): ImageMeta | undefined {
  if (!value || typeof value !== "object") return
  const data = value as Record<string, unknown>
  if (typeof data.prompt !== "string" || !data.prompt.trim() || typeof data.model !== "string" || !data.model.trim()) return
  const meta: ImageMeta = { prompt: redactCredentials(data.prompt, key), model: redactCredentials(data.model, key) }
  if (formats.includes(data.format as ImageFormat)) meta.format = data.format as ImageFormat
  if (typeof data.quality === "string" && /^(auto|low|medium|high|xhigh|max)$/.test(data.quality)) meta.quality = data.quality
  if (typeof data.size === "string" && /^(auto|\d{1,4}x\d{1,4})$/.test(data.size)) meta.size = data.size
  if (typeof data.background === "string" && /^(auto|opaque|transparent)$/.test(data.background)) meta.background = data.background
  if (Array.isArray(data.refs)) {
    if (data.refs.length > 16 || !data.refs.every(ref => typeof ref === "string" && /^img[1-9]\d*$/.test(ref))) return
    meta.refs = [...data.refs]
  }
  if (data.region && typeof data.region === "object") {
    const { x, y, width, height } = data.region as NonNullable<ImageMeta["region"]>
    if (meta.refs?.length !== 1 || ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 16384 || y + height > 16384) return
    meta.region = { x, y, width, height }
  }
  if (meta.format === "gif") {
    const { frameCount: n, frameDuration: ms } = data
    if (typeof n === "number" && Number.isInteger(n) && n >= 2 && n <= 16) meta.frameCount = n
    if (typeof ms === "number" && ms % 10 === 0 && ms >= 20 && ms <= 2000) meta.frameDuration = ms
  }
  return meta
}

export function picturePart(image: string, meta?: ChatDelta["imageMeta"]) {
  return { type: "image" as const, image, filename: "生成的图像", ...meta && { providerMetadata: { newchat: meta } } }
}
