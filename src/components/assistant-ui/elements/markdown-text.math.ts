import { escapeCurrencyDollars, normalizeMathDelimiters } from "@assistant-ui/react-markdown"
import type { MarkdownTextPrimitiveProps } from "@assistant-ui/react-markdown"
import type { Root } from "hast"
import { visit } from "unist-util-visit"
import remarkMath from "remark-math"
import rehypeKatex from "rehype-katex"
import "katex/dist/katex.min.css"
import "./markdown-text.math.css"

// remark-math 对同一行内的双美元符号也会标为行内公式。
// 只调整已解析的数学节点，保留反引号、代码围栏内的原文。
function displayDoubleDollars() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value)
    visit(tree, "element", (node) => {
      const classes = node.properties.className
      const start = node.position?.start.offset
      if (start === undefined || !Array.isArray(classes) || !classes.includes("math-inline")) return
      if (source.startsWith("$$", start)) {
        node.properties.className = ["language-math", "math-display"]
      }
    })
  }
}

export const mathPlugins = {
  remarkPlugins: [remarkMath],
  rehypePlugins: [
    displayDoubleDollars,
    [rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 50, strict: "ignore" }],
  ],
  preprocess: (text: string) => escapeCurrencyDollars(normalizeMathDelimiters(text)),
} satisfies Pick<MarkdownTextPrimitiveProps, "remarkPlugins" | "rehypePlugins" | "preprocess">
