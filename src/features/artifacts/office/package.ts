import JSZip from "jszip"
import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import { limits } from "@/runtime/tasks/state"
import { largeError, type Picture } from "./content"

export const ns = {
  word: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  sheet: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  slides: "http://schemas.openxmlformats.org/presentationml/2006/main",
  drawing: "http://schemas.openxmlformats.org/drawingml/2006/main",
  rel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }
export function xml(value: string) {
  // 按最终单元格或段落脱敏，覆盖去掉 Markdown 标记后重新拼合的内容。
  return redactCredentials(value, getSession()?.apiKey).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[&<>"']/g, c => entities[c])
}

export function fitImage(image: Picture, maxWidth: number, maxHeight: number) {
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height)
  return { cx: Math.max(1, Math.round(scale * image.width)), cy: Math.max(1, Math.round(scale * image.height)) }
}

// 每个包内的路径与关系均来自生成器。模型正文只作为经过 XML 转义的值，不提供目标地址或部件名称。
export class OfficePackage {
  private readonly zip = new JSZip()
  private readonly types: string[] = []
  private readonly relationships = new Map<string, string[]>()
  private bytes = 0
  private images = 0

  constructor(main: string) {
    this.link("", "officeDocument", main)
  }

  part(path: string, type: string, body: string) {
    this.bytes += new TextEncoder().encode(body).length
    if (this.bytes > 24 * 1024 * 1024) throw new Error(largeError)
    this.zip.file(path, declaration + body, { createFolders: false })
    this.types.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`)
  }

  link(from: string, type: string, target: string) {
    const links = this.relationships.get(from) ?? []
    const id = "rId" + (links.length + 1)
    links.push(`<Relationship Id="${id}" Type="${ns.rel}/${type}" Target="${target}"/>`)
    this.relationships.set(from, links)
    return id
  }

  image(image: Picture, from: string) {
    const name = "image" + ++this.images + "." + image.ext
    this.zip.file(from.split("/")[0] + "/media/" + name, image.data, { base64: true, createFolders: false })
    const id = this.link(from, "image", (from.startsWith("word/") ? "" : "../") + "media/" + name)
    return { id, index: this.images }
  }

  async finish() {
    for (const [path, relations] of this.relationships) {
      const slash = path.lastIndexOf("/") + 1
      const file = path.slice(0, slash) + "_rels/" + path.slice(slash) + ".rels"
      this.zip.file(file, declaration + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.join("")}</Relationships>`, { createFolders: false })
    }
    this.zip.file("[Content_Types].xml", declaration +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
      '<Default Extension="jpeg" ContentType="image/jpeg"/>' + this.types.join("") + "</Types>")
    const bytes = await this.zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } })
    if (bytes.byteLength > limits.artifactBytes) throw new Error(largeError)
    return bytes
  }
}
