import { largeError, parseReport, type Block } from "./content"

type Positioned = { block: Block; y: number; h: number }
export type Slide = { title: string; titleSize: number; titleHeight: number; items: Positioned[] }
const width = (text: string) => text.replace(/[^\p{ASCII}]/gu, "xx").length
const contentEnd = 493

// 预览和 PPTX 使用同一份分页结果。表格跨页时保留表头，长段落按行切开。
export function slides(text: string) {
  const result: Slide[] = []
  for (const page of parseReport(text)) {
    const blocks = [...page.blocks]
    const first = blocks[0]
    const title = first.type === "heading" ? first.text : ""
    if (title) blocks.shift()
    const titleSize = width(title) <= 50 ? 31 : width(title) <= 120 ? 24 : 18
    const titleHeight = Math.max(46, Math.ceil(width(title) * titleSize * 0.57 / 870) * titleSize * 1.4 + 4)
    if (titleHeight > 200) throw new Error(largeError)
    const top = title ? 46 + titleHeight : 40
    let items: Positioned[] = []
    let y = top
    const flush = () => {
      result.push({ title, titleSize, titleHeight, items })
      if (result.length > 250) throw new Error(largeError)
      items = []
      y = top
    }
    const place = (block: Block, h: number) => {
      if (h > contentEnd - top) throw new Error(largeError)
      if (items.length && y + h > contentEnd) flush()
      items.push({ block, h, y })
      y += h + 8
    }
    for (const block of blocks) {
      if (block.type === "image") {
        place(block, Math.min(243, contentEnd - top, Math.max(60, 842 * block.height / block.width)))
      } else if (block.type === "table") {
        const columns = block.rows[0].length
        if (columns > 10) throw new Error(largeError)
        const rowHeight = (row: string[]) => 12 + 20 * Math.max(1, ...row.map(cell => Math.ceil(width(cell) * 9 / (860 / columns - 12))))
        const header = block.rows[0]
        let rows = [header]
        let h = rowHeight(header)
        for (const row of block.rows.slice(1)) {
          const next = rowHeight(row)
          if (h + next > contentEnd - top && rows.length > 1) {
            place({ type: "table", rows }, h)
            rows = [header]
            h = rowHeight(header)
          }
          h += next
          rows.push(row)
        }
        place({ type: "table", rows }, h)
      } else {
        const size = block.type === "source" ? 13 : block.type === "heading" ? 21 : 18
        const line = Math.floor(830 / (size * 0.6))
        const capacity = Math.floor((contentEnd - top - 6) / (size * 1.45)) * line
        let part = ""
        let length = 0
        function finish() {
          if (block.type === "image" || block.type === "table") return
          place({ ...block, text: part }, Math.ceil(length / line) * size * 1.45 + 6)
          part = ""
          length = 0
        }
        for (const char of block.text) {
          const n = width(char)
          if (length + n > capacity) finish()
          part += char
          length += n
        }
        if (part) finish()
      }
    }
    flush()
  }
  return result
}
