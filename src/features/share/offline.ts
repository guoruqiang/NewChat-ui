import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TextMessagePartProvider, type ThreadMessage } from "@assistant-ui/react"
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown"
import remarkGfm from "remark-gfm"
import type { Root } from "hast"
import { visit } from "unist-util-visit"
import katexCSS from "katex/dist/katex.min.css?raw"
import { bundledLanguages } from "shiki/langs"
import { bundledThemes } from "shiki/themes"
import { getHighlighter } from "@/components/assistant-ui/elements/shiki-highlighter"
import { mathPlugins } from "@/components/assistant-ui/elements/markdown-text.math"
import { site } from "@/config/site"
import { getLanguage, translate as t } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import type { Kind } from "@/features/artifacts/types"
import { downloadBlob } from "@/features/export/use-export-markdown"
import { validPageImage } from "@/features/pages/store"

type Content = string | { message: ThreadMessage; body: string }[]

const css = katexCSS.replace(/@font-face\s*\{[^}]+}/g, "") + `
body{max-width:48rem;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui,sans-serif;background:#fff;color:#191919;overflow-wrap:anywhere}
header{margin-bottom:2rem;border-bottom:1px solid #ddd}header p{font-size:.875rem;color:#555}h1,h2,h3{line-height:1.3}
article{margin:2rem 0}article>h2{font-size:1rem}pre{background:#f6f7f8;padding:1rem;border-radius:12px;white-space:pre-wrap}
code{font-size:.9em}img{max-width:100%}table{border-collapse:collapse;max-width:100%;display:block;overflow:auto}
td,th{border:1px solid #ccc;padding:.25rem .6rem}blockquote{margin:0;border-left:3px solid #ccc;padding-left:1rem}
.katex-display{overflow:auto;padding:.25rem 0}`

function safe(text: string, key?: string) {
  return redactCredentials(text, key).replace(/\b(?:https?|ftp):\/\/[^\s<>"')\]]+/gi, t("外部链接"))
}

// 先加载所需的语法，静态渲染期间只同步生成文本和带内联颜色的 span。
export async function offline(title: string, content: Content, kind: Kind = "markdown", key = getSession()?.apiKey) {
  const theme = "github-light-default"
  const highlighter = await getHighlighter("javascript")
  const source = typeof content === "string" ? content : content.map(m => m.body).join("\n")
  const language = kind === "code" ? title.split(".").at(-1)! : ""
  const languages = new Set([language, ...Array.from(source.matchAll(/^\s*(?:`{3,}|~{3,})[ \t]*([\w.+#-]+)/gm), m => m[1])])
  const load = [...languages].filter((id): id is keyof typeof bundledLanguages => Object.hasOwn(bundledLanguages, id) && !highlighter.getLoadedLanguages().includes(id))
  await Promise.all([highlighter.loadTheme(bundledThemes[theme]), highlighter.loadLanguage(...load.map(id => bundledLanguages[id]))])

  function codeBlock(code: string, lang: string) {
    if (!highlighter.getLoadedLanguages().includes(lang)) return h("pre", null, code)
    const { tokens } = highlighter.codeToTokens(code, { lang, theme })
    return h("pre", null, tokens.map((line, i) => h("code", { key: i }, line.map((token, j) =>
      h("span", { key: j, style: { color: token.color } }, token.content)), "\n")))
  }
  // Markdown 会还原实体和转义字符，因此文本及属性须在解析后再次脱敏。
  function redact() {
    return (tree: Root) => visit(tree, node => {
      if (node.type === "text") node.value = safe(node.value, key)
      if (node.type === "element") {
        for (const [name, value] of Object.entries(node.properties)) {
          if (typeof value === "string") node.properties[name] = safe(value, key)
        }
      }
    })
  }
  function markdown(text: string) {
    return h(TextMessagePartProvider, { text: safe(text, key), isRunning: false },
      h(MarkdownTextPrimitive, {
        ...mathPlugins, remarkPlugins: [remarkGfm, ...mathPlugins.remarkPlugins], smooth: false, skipHtml: true,
        rehypePlugins: [...mathPlugins.rehypePlugins, redact],
        urlTransform: (url, key) => key === "src" && validPageImage(url) ? url : undefined,
        components: {
          a: ({ children }) => h("span", null, children),
          img: ({ src, alt }) => src ? h("img", { src, alt }) : alt || t("图片未包含"),
          CodeHeader: () => null,
          SyntaxHighlighter: ({ code, language }) => codeBlock(code, language),
        },
      }))
  }

  const body = typeof content === "string" ? kind === "markdown" ? markdown(content) : codeBlock(safe(content, key), language) :
    content.filter(({ message }) => message.role === "user" || message.role === "assistant").map(({ message, body }) =>
      h("article", { key: message.id }, h("h2", null, t(message.role === "user" ? "用户" : "助手")), markdown(body),
        [...message.content, ...message.attachments?.filter(file => file.type === "image").flatMap(file => file.content) ?? []].flatMap((part, i) =>
          part.type === "image" && validPageImage(part.image) ? [h("img", { key: i, src: part.image, alt: t("图片") })] : [])))
  const lang = getLanguage()
  const html = renderToStaticMarkup(h("html", { lang },
    h("head", null, h("meta", { charSet: "utf-8" }),
      h("meta", { httpEquiv: "Content-Security-Policy", content: "default-src 'none'; style-src 'unsafe-inline'; img-src data:" }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("title", null, safe(title, key)), h("style", null, css)),
    h("body", null, h("header", null, h("h1", null, safe(title, key)),
      h("p", null, safe(site.name, key), " · ", t("导出时间"), " ", new Date().toLocaleString(lang))), h("main", null, body))))
  // HTML 中的 MathML 与 SVG 由标签进入各自命名空间，无须写外部地址。
  return "<!doctype html>" + html.replace(/ xmlns(?::\w+)?="[^"]*"/g, "")
}

export async function downloadOffline(title: string, content: Content, kind?: Kind, key = getSession()?.apiKey) {
  const html = await offline(title, content, kind, key)
  const name = safe(title, key).replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_").replace(/^\.+|[. ]+$/g, "").trim()
  downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), (name || t("离线文件")) + ".html")
}
