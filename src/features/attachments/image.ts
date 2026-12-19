import { AttachmentError } from "./limits"

export const maxImageSide = 2048

export async function compressImage(file: File, signal: AbortSignal) {
  const image = await createImageBitmap(file)
  try {
    signal.throwIfAborted()
    const longest = Math.max(image.width, image.height)
    const scale = Math.min(1, maxImageSide / longest)
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext("2d")
    if (!context) throw new AttachmentError("浏览器无法处理这张图片。")
    context.imageSmoothingQuality = "high"
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.85))
    signal.throwIfAborted()
    if (!blob) throw new AttachmentError("图片压缩失败，请换一张图片。")
    if (
      scale === 1 &&
      file.size <= blob.size &&
      ["image/png", "image/jpeg", "image/webp"].includes(file.type)
    ) {
      return file
    }
    return new File([blob], file.name, { type: blob.type })
  } finally {
    image.close()
  }
}
