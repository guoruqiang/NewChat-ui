import { getFileDataURL } from "@assistant-ui/core/internal"
import type { ThreadMessage } from "@assistant-ui/react"
import { site } from "@/config/site"
import { base64Size, pdfLimitReason, requestLimit, type DocumentMeta } from "@/features/attachments/limits"
import { supportsImages, supportsPdf } from "@/features/attachments/models"
import { getSession } from "@/lib/api/session"
import { modelCatalog } from "@/lib/model-catalog"
import { ApiError, type ChatSettings, type Session, type WireContent, type WireMessage } from "@/lib/types"

// 两个协议均已剔除 fallback 且能正确序列化文件后，再将这里改为 true。
export const nativeFilesWired = false
export type PreparedMessage = { role: WireMessage["role"]; content: WireContent<true> }
type Parts = Exclude<WireContent<true>, string>
type Attachment = NonNullable<ThreadMessage["attachments"]>[number] & DocumentMeta

function recentMessages(messages: readonly ThreadMessage[], count?: number) {
  return count === undefined ? messages : messages.slice(-Math.max(1, count))
}

function assemble(messages: readonly ThreadMessage[], systemPrompt?: string, replacements?: Map<Attachment, Parts>, labels?: Map<ThreadMessage, string>) {
  const result: PreparedMessage[] = []
  if (systemPrompt?.trim()) result.push({ role: "system", content: systemPrompt })
  for (const message of messages) {
    const parts: Parts = []
    function append(content: ThreadMessage["content"] | Attachment["content"]) {
      for (const part of content) {
        if (part.type === "text" && part.text) parts.push({ type: "text", text: part.text })
        else if (message.role === "user" && part.type === "image") {
          parts.push({ type: "image_url", image_url: { url: part.image } })
        }
      }
    }
    append(message.content)
    for (const attachment of message.attachments ?? []) {
      const replacement = replacements?.get(attachment)
      if (replacement) parts.push(...replacement)
      else if ((attachment as DocumentMeta).info?.scanPages) {
        parts.push({ type: "text", text: scanLabel(attachment.name) })
        append(attachment.content.slice(0, site.maxScanPages))
      } else append(attachment.content)
    }
    const label = labels?.get(message)
    if (label) parts.push({ type: "text", text: label })
    // SimpleTextAttachmentAdapter 已经包装了带文件名的正文。
    const content = parts.every(p => p.type === "text") ? parts.map(p => p.text).join("\n") : parts
    if (content.length) result.push({ role: message.role, content })
  }
  return result
}

const scanLabel = (name: string) => "扫描件「" + name.replace(/[\r\n]/g, " ") + "」"

export function convertMessages(
  messages: readonly ThreadMessage[],
  { systemPrompt, contextCount }: ChatSettings = {},
  labels?: Map<ThreadMessage, string>,
): WireMessage[] {
  // 不传替换表的同步路径只能产生文字和图片。
  return assemble(recentMessages(messages, contextCount), systemPrompt, undefined, labels) as WireMessage[]
}

type Options = { model: string; signal?: AbortSignal; wired?: boolean; forceImages?: boolean }

async function encodedPdf(blob: Blob, name: string, pages: number | undefined, signal: AbortSignal) {
  if (pdfLimitReason(blob.size, 0)) return
  // T 的原件没有记录页数。
  const count = pages ?? await (await import("@/features/attachments/pdf")).pdfPageCount(blob, signal)
  if (pdfLimitReason(blob.size, count)) return
  return getFileDataURL(new File([blob], name, { type: "application/pdf" }), { signal })
}

export async function prepareMessages(messages: readonly ThreadMessage[], settings: ChatSettings,
  { model, signal = new AbortController().signal, wired = nativeFilesWired, forceImages = false }: Options): Promise<PreparedMessage[]> {
  const session = getSession()
  if (!wired || !session || !supportsImages(model)) return convertMessages(messages, settings)
  const direct = !forceImages && supportsPdf(model)
  const recent = recentMessages(messages, settings.contextCount)
  const replacements = new Map<Attachment, Parts>()
  const encoded = new Map<string, string>()
  let remaining = requestLimit()
  // 最近的问题优先。重复引用只读取一次，每次发送都扣除实际的 Base64 长度。
  for (let i = recent.length - 1; i >= 0; i--) {
    const message = recent[i]
    if (message.role !== "user") continue
    const attachments: readonly Attachment[] = message.attachments ?? []
    let questionBytes = attachments.reduce((sum, a) => sum + Math.max(a.fileSize ?? 0, a.info?.scanBytes ?? 0), 0)
    for (const attachment of attachments) {
      const { fileId, fileSize = 0, info, name, contentType, content } = attachment
      if (!fileId || !(contentType === "application/pdf" || /\.pdf$/i.test(name))) continue
      const needImages = info?.scanned && !info.scanPages
      const fallback = info?.scanned ? scanLabel(name) + "没有文字层，未提供可读取的页面。" :
        content.find(part => part.type === "text")?.text
      if (!fallback) continue
      const eligible = direct && !pdfLimitReason(fileSize, info?.pages ?? 0)
      if (eligible && base64Size(fileSize) > remaining) remaining = 0
      if (!(eligible && remaining) && !needImages) continue
      signal.throwIfAborted()
      let blob: Blob | undefined
      try {
        let data = eligible && remaining ? encoded.get(fileId) : undefined
        if (!data) {
          blob = await (await import("@/lib/files")).readOriginal(session.accountId, fileId)
          signal.throwIfAborted()
          if (eligible && remaining) {
            if (base64Size(blob.size) > remaining) remaining = 0
            else data = await encodedPdf(blob, name, info?.pages, signal)
          }
        }
        if (data) {
          const size = data.length - data.indexOf(",") - 1
          if (size <= remaining) {
            remaining -= size
            encoded.set(fileId, data)
            replacements.set(attachment, [{ type: "file", file: { filename: name, file_data: data }, fallback }])
            continue
          }
          remaining = 0
        }
      } catch {
        signal.throwIfAborted()
        // 已删除或不可读的原件保留已有正文和扫描页。
        continue
      }
      // 直读过的扫描件没有预渲染页面，切换模型或额度不足时才转图片。
      if (needImages && blob) {
        const { images, scanBytes } = await (await import("@/features/attachments/pdf")).scanImages(blob, name, signal)
        questionBytes += Math.max(0, scanBytes - fileSize)
        if (questionBytes > requestLimit()) throw new ApiError("model",
          `扫描页与其他附件合计超过单次提问上限 ${site.maxQuestionMB} MB，请减少附件后重试。`)
        replacements.set(attachment, [
          { type: "text", text: scanLabel(name) },
          ...images.map(url => ({ type: "image_url" as const, image_url: { url } })),
        ])
      }
    }
  }
  signal.throwIfAborted()
  if (session !== getSession()) throw new DOMException("会话已切换", "AbortError")
  return assemble(recent, settings.systemPrompt, replacements)
}

export function hasFiles(messages: readonly PreparedMessage[]) {
  return messages.some(({ content }) => Array.isArray(content) && content.some(p => p.type === "file"))
}

export function withoutFiles(messages: readonly PreparedMessage[]): WireMessage[] {
  return messages.map(({ role, content }) => ({
    role, content: typeof content === "string" ? content : content.map(part =>
      part.type === "file" ? { type: "text" as const, text: part.fallback } : part),
  }))
}

export const pdfFallbackNotice = "该模型不支持直接读取 PDF，已改用提取的文字"
export const pdfTooLargeNotice = "请求体积过大，已改用提取的文字"

export function pdfFallback(error: unknown, sentFiles: boolean, streaming = false) {
  if (sentFiles && !streaming && error instanceof ApiError &&
      (error.kind === "server" || error.kind === "context" && error.status === 413)) {
    if (error.status === 413) return { retry: true, disable: false, notice: pdfTooLargeNotice }
    if (error.status === 400 || error.status === 415) return { retry: true, disable: true, notice: pdfFallbackNotice }
  }
  return { retry: false, disable: false, notice: "" }
}

// 只在文字重发完整成功后，由请求层显式调用。
export function disablePdf(model: string, session: Session | null) {
  if (!session || session !== getSession()) return
  const catalog = modelCatalog(session)
  catalog.save(catalog.snapshot().models.map(item =>
    item.id === model ? { ...item, edited: true, pdf: false } : item))
}
