import type { Root } from "hast"
import { visit } from "unist-util-visit"

// Markdown 会还原实体和转义字符，因此文本及属性须在解析后再次脱敏。
export function redactTree(safe: (text: string) => string) {
  return () => (tree: Root) => visit(tree, node => {
    if (node.type === "text") node.value = safe(node.value)
    if (node.type === "element") {
      for (const [name, value] of Object.entries(node.properties)) {
        if (typeof value === "string") node.properties[name] = safe(value)
      }
    }
  })
}
