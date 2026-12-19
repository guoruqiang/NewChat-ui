import mammoth from "mammoth"
import { AttachmentError } from "./limits"

export async function readDocx(file: File) {
  const arrayBuffer = await file.arrayBuffer()
  try {
    const result = await mammoth.extractRawText({ arrayBuffer })
    return result.value.trim()
  } catch {
    throw new AttachmentError("无法读取 Word 文档，请检查文件是否完整并保存为 .docx 格式。")
  }
}
