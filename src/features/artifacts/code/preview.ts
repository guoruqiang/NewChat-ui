import { parseFragment, type DefaultTreeAdapterTypes } from "parse5"
import { fileKind } from "../types"

// 在独立的语法树中解析原文。仅把下列静态元素和排版属性写入新文档，原节点不进入浏览器。
const tags = new Set(("main header footer nav section article aside div span p h1 h2 h3 h4 h5 h6 ol ul li dl dt dd " +
  "b i strong em small code pre kbd sub sup blockquote time address details summary br hr figure figcaption " +
  "table caption colgroup col thead tbody tfoot tr td th button label input select option textarea a img").split(" "))
const empty = new Set(["img", "hr", "br", "input", "col"])
const attrs = new Set("id class title alt width height lang dir colspan rowspan scope type value checked selected placeholder open".split(" "))
const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }
const escape = (value: string) => value.replace(/[&<>"]/g, c => entities[c])
const cssUnsafe = /[\\<>@]|\/\*|(?:url|src|image|image-set|cross-fade|element|paint|expression|attr|var|env)\s*\(|(?:https?|data|blob|file|javascript):/i
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; worker-src 'none'"

function declarations(style: CSSStyleDeclaration) {
  const rules = []
  for (let i = 0; i < style.length; i++) {
    const prop = style.item(i)
    const value = style.getPropertyValue(prop)
    if (prop.startsWith("--") || !/^[a-z-]+$/i.test(prop) || /^(?:animation|transition|behavior|-moz-binding|cursor|content)/i.test(prop) ||
        cssUnsafe.test(value)) continue
    rules.push(prop + ":" + value + (style.getPropertyPriority(prop) ? "!important" : "") + ";")
  }
  return rules.join("")
}

function css(rules: CSSRuleList, depth = 0): string {
  if (depth > 6) return ""
  const output: string[] = []
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule && !cssUnsafe.test(rule.selectorText)) {
      output.push(rule.selectorText + "{" + declarations(rule.style) + "}")
    } else if (rule instanceof CSSMediaRule && !cssUnsafe.test(rule.conditionText)) {
      output.push("@media " + rule.conditionText + "{" + css(rule.cssRules, depth + 1) + "}")
    }
  }
  return output.join("\n")
}

function styleSheet(source: string) {
  // 构造的样式表不会应用到宿主文档。重建规则，不保留导入、字体、动画或网络引用。
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(source.replace(/@import\s+[^;]*;?/gi, ""))
  return css(sheet.cssRules)
}

function relative(path: string, ref: string) {
  const name = path.slice(0, path.lastIndexOf("/") + 1) + ref.replace(/^\.\//, "")
  try {
    if (fileKind(name) === "code" && /\.css$/i.test(name)) return name
  } catch { /* 目录穿越、绝对路径和外部地址均不解析 */ }
}

export function staticDocument(path: string, files: ReadonlyMap<string, string>) {
  const html = files.get(path)
  if (html === undefined || !/\.html?$/i.test(path) || fileKind(path) !== "code") throw new Error("无法预览这些文件。")
  const input = parseFragment(html)
  const styles: string[] = []
  const seen = new Set<string>()
  let count = 0
  let budget = 0
  function node(el: DefaultTreeAdapterTypes.ChildNode, depth: number): string {
    if (depth > 80 || ++count > 30_000) throw new Error("无法预览这些文件。")
    if ("value" in el) return escape(el.value)
    if (!("tagName" in el) || el.namespaceURI !== "http://www.w3.org/1999/xhtml") return ""
    const tag = el.tagName
    const attr = (name: string) => el.attrs.find(a => a.name === name)?.value
    if (tag === "link" && attr("rel")?.toLowerCase() === "stylesheet") {
      const key = relative(path, attr("href") ?? "")
      if (key && files.has(key) && !seen.has(key)) {
        styles.push(styleSheet(files.get(key)!))
        seen.add(key)
      }
      return ""
    }
    if (tag === "style") {
      styles.push(styleSheet(el.childNodes.map(c => "value" in c ? c.value : "").join("")))
      return ""
    }
    if (!tags.has(tag)) return ""
    const attributes: string[] = []
    for (const attr of el.attrs) {
      if (!attrs.has(attr.name) && !/^aria-[a-z-]+$/.test(attr.name)) continue
      if (attr.name === "type" && !/^(?:button|text|radio|checkbox)$/i.test(attr.value)) continue
      attributes.push(" " + attr.name + '="' + escape(attr.value) + '"')
    }
    const inline = attr("style")
    if (inline) {
      const style = document.createElement("span").style
      style.cssText = inline
      attributes.push(' style="' + escape(declarations(style)) + '"')
    }
    if (["button", "input", "textarea", "select"].includes(tag)) attributes.push(" disabled")
    if (tag === "img") {
      const src = attr("src") ?? ""
      if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/i.test(src)) attributes.push(' src="' + src + '"')
    }
    const open = "<" + tag + attributes.join("") + ">"
    budget += open.length
    if (budget > 4 * 1024 * 1024) throw new Error("无法预览这些文件。")
    if (empty.has(tag)) return open
    return open + Array.from(el.childNodes, n => node(n, depth + 1)).join("") + "</" + tag + ">"
  }
  const body = Array.from(input.childNodes, n => node(n, 1)).join("")
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<style>" + styles.join("\n") + "</style></head><body>" + body + "</body></html>"
}
