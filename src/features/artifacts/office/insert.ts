import { limits } from "@/runtime/tasks/state"
import { invalidImage, largeError } from "./content"

// 由用户在工作区选择图片。重新编码去除原文件元数据，图片只嵌入编辑稿，不写入原件库或上传。
export async function insertPicture(file: File, text: string) {
  if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > 12 * 1024 * 1024) throw new Error(invalidImage)
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(invalidImage) })
  try {
    const scale = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext("2d")
    if (!context) throw new Error(invalidImage)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const url = canvas.toDataURL(file.type, 0.85)
    const label = file.name.replace(/[[\]\r\n]/g, " ")
    const body = text + "\n\n![" + label + "](" + url + ")\n"
    if (new TextEncoder().encode(body).length > limits.artifactBytes) throw new Error(largeError)
    return body
  } finally { bitmap.close() }
}
