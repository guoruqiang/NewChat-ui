// 只保留静态矢量内容。导入的 SVG 可能来自外部备份，也可能被下载后单独打开。
const namespace = "http://www.w3.org/2000/svg"
const elements = new Set(("svg g defs symbol title desc style use path circle ellipse rect line polyline polygon text tspan textPath " +
  "linearGradient radialGradient stop clipPath mask marker pattern filter feBlend feColorMatrix feComponentTransfer " +
  "feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA " +
  "feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting " +
  "feSpotLight feTile feTurbulence").split(" "))
// CSS 只接受本图内的片段引用，不保留转义、注释、导入或可拼装外部资源的函数。
function outside(value: string) {
  const css = value.replace(/url\(\s*(["']?)#[\w.:-]+\1\s*\)/gi, "")
  return /@|\\|\/\*|(?:url|image(?:-set)?|src|var|attr)\s*\(|(?:https?|data|javascript):/i.test(css)
}

export function cleanSvg(text: string) {
  const invalid = new Error("图像格式无效。")
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw invalid
  const doc = new DOMParser().parseFromString(text, "image/svg+xml")
  const root = doc.documentElement
  if (root.localName !== "svg" || root.namespaceURI && root.namespaceURI !== namespace || doc.querySelector("parsererror")) throw invalid
  for (const node of [root, ...root.querySelectorAll("*")]) {
    if (!elements.has(node.localName) || node.namespaceURI !== root.namespaceURI ||
        node.localName === "style" && outside(node.textContent ?? "")) {
      node.remove()
      continue
    }
    for (const child of [...node.childNodes]) if (![1, 3, 4].includes(child.nodeType)) child.remove()
    for (const { name, localName, value } of [...node.attributes]) {
      if (name === "xmlns" || name === "xmlns:xlink" && value === "http://www.w3.org/1999/xlink") continue
      if (/^on|^base$|^src$/i.test(localName) || outside(value) ||
          localName === "href" && !/^#[\w.:-]+$/.test(value)) node.removeAttribute(name)
    }
  }
  if (!root.namespaceURI) root.setAttribute("xmlns", namespace)
  const box = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number)
  if (box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 &&
      ["width", "height"].some(name => /^(?:|auto|.*%)$/i.test(root.getAttribute(name)?.trim() ?? ""))) {
    root.setAttribute("width", String(box[2]))
    root.setAttribute("height", String(box[3]))
  }
  return new XMLSerializer().serializeToString(root)
}

export function svgData(data: string, key?: string) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(data), ch => ch.charCodeAt(0)))
  const safe = cleanSvg(text)
  if (key && (text.includes(key) || safe.includes(key))) throw new Error("图像格式无效。")
  const bytes = new TextEncoder().encode(safe)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return "data:image/svg+xml;base64," + btoa(binary)
}
