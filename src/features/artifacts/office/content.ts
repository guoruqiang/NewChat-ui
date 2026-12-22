import { limits } from "@/runtime/tasks/state"
import { redactCredentials } from "@/runtime/tasks/redact"

export const exportError = "生成失败，请检查编辑稿后重试。"
export const largeError = "内容超过导出上限。请缩短内容或下载编辑稿。"
export const invalidCsv = "表格引号没有正确成对，请修改后重试。"
export const invalidImage = "图片无效，请改用本机 PNG 或 JPEG。"
export type Format = "docx" | "pptx" | "xlsx"
export type Picture = { type: "image"; label: string; ext: "png" | "jpeg"; data: string; width: number; height: number }
export type Block =
  | { type: "heading" | "paragraph" | "item" | "source"; text: string; level?: number }
  | { type: "table"; rows: string[][] }
  | Picture
export type PageContent = { blocks: Block[] }

export function checkInput(text: string) {
  if (!text.trim()) throw new Error("请先填写内容。")
  if (new TextEncoder().encode(text).length > limits.artifactBytes) throw new Error(largeError)
}

// 图片只取编辑稿中的嵌入字节。解析尺寸时不创建外部资源、不对 URL 发起请求。
export function picture(line: string): Picture | undefined {
  const match = /^!\[([^\]]*)\]\(data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)\)$/.exec(line)
  if (!match) {
    if (line.startsWith("![") && line.includes("](data:")) throw new Error(invalidImage)
    return
  }
  const [, label, ext, data] = match
  try {
    const raw = atob(data)
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    let width = 0
    let height = 0
    if (ext === "png" && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      raw.slice(12, 16) === "IHDR" && raw.slice(-8, -4) === "IEND") {
      width = view.getUint32(16)
      height = view.getUint32(20)
    } else if (ext === "jpeg" && view.getUint16(0) === 0xffd8 && view.getUint16(bytes.length - 2) === 0xffd9) {
      for (let i = 2; i + 9 < bytes.length && bytes[i] === 255; ) {
        const marker = bytes[i + 1]
        if ([0xc0, 0xc1, 0xc2].includes(marker)) {
          height = view.getUint16(i + 5)
          width = view.getUint16(i + 7)
          break
        }
        i += 2 + view.getUint16(i + 2)
      }
    }
    if (width > 0 && height > 0 && width * height <= 24_000_000) {
      return { type: "image", label, ext: ext === "png" ? ext : "jpeg", data, width, height }
    }
  } catch { /* 统一报告损坏或错误格式 */ }
  throw new Error(invalidImage)
}

// 支持双引号、引号内换行、连续逗号与尾部空单元格。限制展开后的单元格数，避免小文件造成超大 XML。
export function parseCsv(text: string, office = true) {
  if (office) checkInput(text)
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  let closed = false
  let count = 0
  const push = () => {
    if (office && (++count > 100_000 || cell.length > 32767 || row.length >= 16384)) throw new Error(largeError)
    row.push(cell)
    cell = ""
    closed = false
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += c; i++ }
      else { quoted = false; closed = true }
    } else if (c === "," || c === "\n") {
      push()
      if (c === "\n") { rows.push(row); row = [] }
    } else if (closed) {
      if (c !== " " && c !== "\t") throw new Error(invalidCsv)
    } else if (c === '"' && !cell) quoted = true
    else cell += c
  }
  if (quoted) throw new Error(invalidCsv)
  if (cell || row.length || closed) { push(); rows.push(row) }
  return rows
}

export function numeric(cell: string) {
  return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell) && cell.replace(/[.-]/g, "").length <= 15
}

// CSV 不具备类型声明。保留安全单元格原文，仅为可能被表格程序解释为公式的字段加文本前缀。
export function safeCsv(text: string, key?: string) {
  const formula = /^[\s\uFEFF]*[=+\-@＝＋－＠]/
  const quote = (value: string) => /[",\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
  if (!/[=+\-@＝＋－＠]/.test(text) && text === redactCredentials(text, key)) return text
  let rows: string[][]
  try { rows = parseCsv(text, false) }
  catch {
    // 草稿允许暂时不成对的引号。按分隔符保守保护字段，始终可下载供用户修改。
    return redactCredentials(text, key).replace(/(^|[,\r\n])("?)([ \t]*[=+\-@＝＋－＠])/g, "$1$2'$3")
  }
  let changed = false
  for (const row of rows) row.forEach((value, i) => {
    const safe = redactCredentials(value, key)
    row[i] = formula.test(safe) && !numeric(safe) ? "'" + safe : safe
    if (row[i] !== value) changed = true
  })
  return changed ? rows.map(row => row.map(quote).join(",")).join("\r\n") : text
}

function cells(line: string) {
  return line.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(c => c.trim().replaceAll("\\|", "|"))
}

function plain(line: string) {
  return line.replace(/!?\[([^\]\n]{0,300})\]\((https?:\/\/[^\s)]{1,2000})\)/g, "$1 ($2)")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1")
}

export function parseReport(text: string) {
  checkInput(text)
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  if (lines.length > 10000) throw new Error(largeError)
  const pages: PageContent[] = []
  let blocks: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (/^---+$/.test(line)) {
      if (blocks.length) pages.push({ blocks })
      blocks = []
      continue
    }
    const image = picture(line)
    if (image) { blocks.push(image); continue }
    if (line.includes("|") && lines[i + 1]?.includes("|") && cells(lines[i + 1].trim()).every(c => /^:?-{2,}:?$/.test(c))) {
      const rows = [cells(line).map(plain)]
      i++
      while (i + 1 < lines.length && lines[i + 1].includes("|")) rows.push(cells(lines[++i].trim()).map(plain))
      const cols = rows.reduce((max, r) => Math.max(max, r.length), 0)
      if (cols > 63 || cols * rows.length > 20_000) throw new Error(largeError)
      for (const row of rows) while (row.length < cols) row.push("")
      blocks.push({ type: "table", rows })
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    const item = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(line)
    if (heading) blocks.push({ type: "heading", text: plain(heading[2]), level: heading[1].length })
    else if (item) blocks.push({ type: "item", text: plain(item[1]) })
    else blocks.push({ type: /^(?:来源|参考|Sources?|References?)[:：\s]/i.test(line) ? "source" : "paragraph", text: plain(line) })
  }
  if (blocks.length) pages.push({ blocks })
  if (!pages.length) throw new Error("请先填写内容。")
  if (pages.length > 250) throw new Error(largeError)
  return pages
}
