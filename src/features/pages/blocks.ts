import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import { validPageImage, type Block, type Source } from "./store"

export const blockLabels = {
  heading: "标题", paragraph: "段落", list: "列表", table: "普通表格", code: "代码", image: "图片", quote: "引用",
} as const

export function emptyBlock(type: Block["type"] = "paragraph"): Block {
  const id = crypto.randomUUID()
  if (type === "table") return { id, type, rows: [["", ""], ["", ""]] }
  if (type === "list") return { id, type, items: [""] }
  if (type === "heading") return { id, type, level: 2, text: "" }
  if (type === "code") return { id, type, text: "", language: "" }
  if (type === "image") return { id, type, text: "", image: "" }
  return { id, type, text: "" }
}

// 保留原始行内 Markdown 和公式，块的边界由与聊天相同的 GFM 解析器给出。
export function toBlocks(markdown: string, source?: Source): Block[] {
  const root = unified().use(remarkParse).use(remarkGfm).parse(markdown)
  const raw = (node: { position?: typeof root.position }) => markdown.slice(node.position!.start.offset, node.position!.end.offset)
  return root.children.map((node): Block => {
    const base = { id: crypto.randomUUID(), source }
    if (node.type === "code") return { ...base, type: "code", language: node.lang?.replaceAll("`", "") ?? "", text: node.value }
    if (node.type === "heading") return { ...base, type: "heading", level: node.depth,
      text: raw(node).replace(/^#{1,6}\s*/, "").replace(/\n[=-]+$/, "") }
    if (node.type === "blockquote") return { ...base, type: "quote", text: raw(node).replace(/^> ?/gm, "") }
    if (node.type === "list") return { ...base, type: "list",
      items: node.children.map(child => raw(child).replace(/^(?:[-+*]|\d+[.)])\s*/, "")) }
    if (node.type === "table") {
      const rows = node.children.map(row => row.children.map(cell => raw(cell).replace(/^\|/, "")
        .replace(/\|$/, "").trim().replaceAll("\\|", "|")))
      const width = rows.reduce((max, r) => Math.max(max, r.length), 0)
      for (const row of rows) while (row.length < width) row.push("")
      return { ...base, type: "table", rows }
    }
    if (node.type === "paragraph" && node.children.length === 1 && node.children[0].type === "image") {
      const { url, alt } = node.children[0]
      if (validPageImage(url)) return { ...base, type: "image", text: alt ?? "", image: url }
    }
    return { ...base, type: "paragraph", text: raw(node) }
  })
}

export function toMarkdown(blocks: Block[]) {
  return blocks.map(block => {
    switch (block.type) {
      case "heading": return "#".repeat(block.level) + " " + block.text
      case "paragraph": return block.text
      case "quote": return block.text.replace(/^/gm, "> ")
      case "list": return block.items.map(item => "- " + item).join("\n")
      case "table": {
        const rows = block.rows.map(row => "| " + row.map(cell => cell.replaceAll("|", "\\|")).join(" | ") + " |")
        rows.splice(1, 0, "|" + " --- |".repeat(block.rows[0].length))
        return rows.join("\n")
      }
      case "code": {
        const fence = "`".repeat(Math.max(3, ...Array.from(block.text.matchAll(/^`+/gm), m => m[0].length + 1)))
        return fence + block.language + "\n" + block.text + "\n" + fence
      }
      case "image": return block.image ? "![" + block.text.replace(/[\]\r\n]/g, " ") + "](" + block.image + ")" : ""
    }
  }).filter(Boolean).join("\n\n")
}
