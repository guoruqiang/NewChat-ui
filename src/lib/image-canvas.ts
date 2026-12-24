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
