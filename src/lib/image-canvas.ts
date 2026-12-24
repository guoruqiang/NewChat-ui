import type { ImageRegion } from "./types"

export async function rasterize(image: string, options: { type?: "png" | "jpeg" | "webp"; side?: number } = {}) {
  const source = new Image()
  source.src = image
  await source.decode()
  const longest = Math.max(source.naturalWidth, source.naturalHeight)
  const scale = Math.min(1, (options.side ?? 4096) / longest)
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  const context = canvas.getContext("2d")
  if (!context || !longest) throw new Error("无法读取原图。")
  if (options.type === "jpeg") {
    context.fillStyle = "#fff"
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  const result = canvas.toDataURL("image/" + (options.type ?? "png"), 0.92)
  if (!result.startsWith("data:image/")) throw new Error("无法读取原图。")
  return result
}

// 恢复时只从原图尺寸和整数选区重建，不持久化遮罩或重复保存原图。
export async function regionMask(original: string, region: ImageRegion) {
  const image = new Image()
  image.src = original
  await image.decode()
  const { naturalWidth: width, naturalHeight: height } = image
  if (region.x + region.width > width || region.y + region.height > height) throw new Error("无法读取原图。")
  const canvas = Object.assign(document.createElement("canvas"), { width, height })
  const context = canvas.getContext("2d")!
  context.fillRect(0, 0, width, height)
  context.clearRect(region.x, region.y, region.width, region.height)
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(mask => mask ? resolve(mask)
    : reject(new Error("无法读取原图。")), "image/png"))
}

export async function keepOutside(original: string, edited: string, mask: string) {
  const [before, after, area] = await Promise.all([original, edited, mask].map(async src => {
    const image = new Image()
    image.src = src
    await image.decode()
    return image
  }))
  const { naturalWidth: width, naturalHeight: height } = before
  // 比例不同说明画面被重新构图，盖回去会错位。
  if (Math.abs(after.naturalWidth / after.naturalHeight / (width / height) - 1) > 0.01) return
  const canvas = () => Object.assign(document.createElement("canvas"), { width, height })
  const outside = canvas(), layer = outside.getContext("2d")!
  layer.drawImage(area, 0, 0, width, height)
  layer.globalCompositeOperation = "source-in"
  layer.drawImage(before, 0, 0)
  const result = canvas(), context = result.getContext("2d")!
  context.drawImage(after, 0, 0, width, height)
  // 先清空选区外，避免原图的透明部分露出新图。
  context.globalCompositeOperation = "destination-out"
  context.drawImage(area, 0, 0, width, height)
  context.globalCompositeOperation = "source-over"
  context.drawImage(outside, 0, 0)
  return result.toDataURL("image/png")
}
