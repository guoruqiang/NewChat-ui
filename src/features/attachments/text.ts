import { textLimit } from "./limits"

// 选择文字文件后才加载，不进首屏。
export async function documentText(file: File) {
  const bytes = new Uint8Array(await file.slice(0, (textLimit() + 1) * 4 + 3).arrayBuffer())
  const options = { stream: bytes.length < file.size }
  const little = bytes[0] === 0xff && bytes[1] === 0xfe
  const big = bytes[0] === 0xfe && bytes[1] === 0xff
  let encoding = little ? "utf-16le" : big ? "utf-16be" : "utf-8"
  let body: string
  try { body = new TextDecoder(encoding, { fatal: !little && !big }).decode(bytes, options) }
  catch {
    encoding = "gb18030"
    body = new TextDecoder(encoding).decode(bytes, options)
  }
  function prefixBytes() {
    // 备读的字节不计入比例。GB18030 的双字节和四字节编码不能用 UTF-8 反推。
    if (encoding === "gb18030") {
      let end = 0
      for (let n = 0, limit = textLimit(); n < limit && end < bytes.length; n++) {
        end += bytes[end] < 0x81 ? 1 : bytes[end + 1] >= 0x30 && bytes[end + 1] <= 0x39 ? 4 : 2
      }
      return Math.min(end, bytes.length)
    }
    const prefix = Array.from(body).slice(0, textLimit()).join("")
    if (little || big) return prefix.length * 2 + 2
    const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191
    return new TextEncoder().encode(prefix).length + (bom ? 3 : 0)
  }
  return { body, prefixBytes }
}
