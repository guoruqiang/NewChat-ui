import { countLabel, translate as t } from "@/i18n"
import type { FileLimit } from "@/i18n/files"
import { site } from "@/config/site"

// 提取文字的上限来自站点配置，默认 40 万字符，一般的论文和学位论文可以整篇发送。
export const textLimit = () => site.maxDocumentChars
export const truncationNote = () => `文件较长，已截取前 ${textLimit()} 个字符。`
export const emptyPdf = "没有提取到文字。如果是扫描版 PDF，请把页面转成图片后上传。"

export class AttachmentError extends Error {}

export type DocumentInfo = {
  characters: number
  pages?: number
  scanned?: boolean
  scanPages?: number
  scanBytes?: number
  readPages?: number
  percent?: number
  reason?: string
}
export type DocumentResult = { text: string; info: DocumentInfo; images?: string[] }
export type DocumentMeta = { limit?: FileLimit; info?: DocumentInfo; fileId?: string; fileSize?: number }

export const base64Size = (size: number) => 4 * Math.ceil(size / 3)
export const requestLimit = () => site.maxQuestionMB * 1024 * 1024
export const percentage = (part: number, total: number) => Math.floor(part * 10000 / total) / 100

export function pdfLimitReason(size: number, pages: number, scan = false) {
  const mode = scan ? "改用图片识别" : "改用提取的文字"
  if (size > site.maxPdfMB * 1024 * 1024) return `超过 ${site.maxPdfMB} MB，${mode}`
  if (pages > site.maxPdfPages) return `超过 ${site.maxPdfPages} 页，${mode}`
  if (base64Size(size) > requestLimit()) return `编码后超过 ${site.maxQuestionMB} MB，${mode}`
  return ""
}

export function documentNotice({ info, fileSize }: DocumentMeta, direct: boolean, composer: boolean) {
  if (!info) return ""
  const reason = composer && info.pages && fileSize
    ? (direct ? pdfLimitReason(fileSize, info.pages, info.scanned) : "") : info.reason
  let label = truncatedLabel(info)
  if (info.scanPages) label = composer
    ? countLabel(info.scanPages, "这是扫描件，将按图片识别前 1 页", "这是扫描件，将按图片识别前 {n} 页")
    : countLabel(info.scanPages, "扫描件 · 前 1 页已转为图片", "扫描件 · 前 {n} 页已转为图片")
  else if (info.scanned) label = t("扫描件 · 无文字层")
  const match = reason?.match(/^(编码后)?超过 ([\d.]+) (MB|页)，(改用图片识别|改用提取的文字)$/)
  const message = match ? t(match[1] ? "编码后超过 {max} MB，{mode}" : match[3] === "页" ? "超过 {max} 页，{mode}" : "超过 {max} MB，{mode}", {
    max: match[2], mode: t(match[4] === "改用图片识别" ? "改用图片识别" : "改用提取的文字"),
  }) : reason
  return [label, message].filter(Boolean).join(" · ")
}

export function countCharacters(text: string) {
  let count = 0
  for (const _character of text) count++
  return count
}

export function truncatedLabel(info?: DocumentInfo) {
  if (info?.percent === undefined) return ""
  const label = info.percent ? t("已截取前 {percent}%", { percent: info.percent }) : t("已截取不足 0.01%")
  return info.readPages ? t("{label}（前 {read}/{pages} 页）", { label, read: info.readPages, pages: info.pages ?? "" }) : label
}

// 按 Unicode 码点计数，避免把生僻字或表情截成半个字符。
export function limitText(text: string) {
  const limit = textLimit()
  if (text.length <= limit) return text
  let end = 0
  let remaining = limit
  for (const character of text) {
    end += character.length
    if (--remaining === 0) break
  }
  return end === text.length ? text : `${text.slice(0, end)}\n\n[${truncationNote()}]`
}
