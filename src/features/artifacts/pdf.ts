import { createElement } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { TextMessagePartProvider } from "@assistant-ui/react"
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown"
import remarkGfm from "remark-gfm"
import { mathPlugins } from "@/components/assistant-ui/elements/markdown-text.math"
import { getSession } from "@/lib/api/session"
import { redactTree } from "@/runtime/redact-tree"
import { redactCredentials } from "@/runtime/tasks/redact"

export async function printPdf(text: string, markdown: boolean) {
  const frame = document.createElement("iframe")
  frame.setAttribute("aria-hidden", "true")
  frame.referrerPolicy = "no-referrer"
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0"
  document.body.appendChild(frame)
  const doc = frame.contentDocument!
  const root = createRoot(doc.body)
  try {
    const policy = doc.createElement("meta")
    policy.httpEquiv = "Content-Security-Policy"
    policy.content = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
    const style = doc.createElement("style")
    style.textContent = "@page{margin:18mm}body{font:11pt/1.6 system-ui,sans-serif;overflow-wrap:anywhere}" +
      "h1,h2,h3{break-after:avoid}pre{white-space:pre-wrap}table{border-collapse:collapse;max-width:100%}" +
      "td,th{border:1px solid #aaa;padding:4pt;text-align:left}tr,img{break-inside:avoid}img{max-width:100%}" +
      ".katex-html{display:none}.katex-display{display:block;text-align:center}"
    doc.head.append(policy, style)
    // 首次打印前同步渲染公式，使用浏览器原生 MathML，避免复制页面字体和样式。
    const clean = (value: string) => redactCredentials(value, getSession()?.apiKey)
    const safe = clean(text)
    flushSync(() => root.render(markdown ? createElement(TextMessagePartProvider, { text: safe, isRunning: false },
      createElement(MarkdownTextPrimitive, {
        ...mathPlugins, remarkPlugins: [remarkGfm, ...mathPlugins.remarkPlugins], smooth: false, skipHtml: true,
        rehypePlugins: [...mathPlugins.rehypePlugins, redactTree(clean)],
        urlTransform: (url, key) => key === "src" && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/i.test(url) ? url : undefined,
        components: {
          a: ({ children }) => createElement("span", null, children),
          img: ({ src, alt }) => src ? createElement("img", { src, alt }) : alt,
          CodeHeader: () => null,
          SyntaxHighlighter: ({ code }) => createElement("pre", null, code),
        },
      })) : createElement("pre", null, safe)))
    await Promise.all(Array.from(doc.images, image => image.decode().catch(() => image.replaceWith(image.alt))))
    frame.contentWindow!.print()
  } finally {
    root.unmount()
    frame.remove()
  }
}
