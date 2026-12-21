import {
  CompositeAttachmentAdapter,
  SimpleImageAttachmentAdapter,
  SimpleTextAttachmentAdapter,
  type AssistantClient,
  type Attachment,
  type AttachmentAdapter,
  type PendingAttachment,
} from "@assistant-ui/react"
import type { FileEntry } from "@/lib/files"
import { getAccountId } from "@/lib/api/session"
import { site } from "@/config/site"
import { onHistoryRemoval } from "@/lib/storage"
import { compressImage } from "./image"
import { AttachmentError, base64Size, countCharacters, emptyPdf, limitText, pdfLimitReason, percentage, requestLimit,
  textLimit, type DocumentInfo, type DocumentResult } from "./limits"
import { noImages, supportsImages, supportsPdf } from "./models"
import { nativeFilesWired } from "@/runtime/convert-messages"

const images = new SimpleImageAttachmentAdapter()
const documents = new SimpleTextAttachmentAdapter()
const wordType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

// 同一页面只有一个主输入框。临时聊天也用这个适配器，但没有持久会话。
type Composer = { thread(): string | undefined; attachments(): readonly Attachment[] }
let activeComposer: Composer | undefined
export function registerComposer(composer: Composer) {
  activeComposer = composer
  return () => { if (activeComposer === composer) activeComposer = undefined }
}

// 从资料库再次添加时沿用原有正文或压缩图片。直接添加 CreateAttachment 会丢失原件编号。
type Prepared = { file: File; content?: Attachment["content"]; info?: DocumentInfo; previewOnly?: boolean }
const previews = new WeakMap<File, Prepared>()
export function libraryFile(blob: Blob | undefined, name: string, preview: {
  image?: string; text?: string; info?: DocumentInfo; scans?: string[]
}) {
  const scans = preview.scans?.slice(0, site.maxScanPages)
  // 不带原件的备份也能复用正文或扫描页。仅用处理后的内容计算此次附件大小，不补造原件。
  const file = blob ? new File([blob], name, { type: blob.type }) :
    new File(scans ? scans.map(url => Uint8Array.from(atob(url.split(",")[1]), c => c.charCodeAt(0))) :
      [preview.text ?? ""], name, { type: scans ? "application/pdf" : "text/plain" })
  if (preview.image) previews.set(file, { file, content: [{ type: "image", image: preview.image }] })
  else if (scans && !blob && preview.info) {
    previews.set(file, { file, previewOnly: true, info: { ...preview.info, scanPages: scans.length, scanBytes: file.size },
      content: scans.map(image => ({ type: "image", image })) })
  } else if (preview.text && (!preview.info?.scanned || !blob) && (preview.info || !blob)) {
    const wrapped = preview.text.startsWith('<attachment name="')
    previews.set(file, { file: wrapped ? file : new File([preview.text], name, { type: "text/plain" }),
      previewOnly: !blob, info: preview.info, content: wrapped ? [{ type: "text", text: preview.text }] : undefined })
  }
  return file
}

export async function addLibraryFile(aui: AssistantClient, account: string,
  file: Parameters<typeof libraryFile>[2] & { original?: FileEntry; name: string }, signal?: AbortSignal) {
  const thread = aui.threads.getState().mainThreadId
  const { checkSize, readOriginal } = await import("@/lib/files")
  if (signal?.aborted || account !== getAccountId() || thread !== aui.threads.getState().mainThreadId) return
  const used = attachmentBytes(aui.composer.getState().attachments)
  if (file.original) {
    checkSize(file.original.size, used)
    const blob = await readOriginal(account, file.original.id)
    if (signal?.aborted || account !== getAccountId() || thread !== aui.threads.getState().mainThreadId) return
    await aui.composer.addAttachment(libraryFile(blob, file.name, file))
  } else if (file.image) {
    checkSize(atob(file.image.split(",")[1]).length, used)
    await aui.composer.addAttachment({ name: file.name, type: "image", contentType: file.image.slice(5, file.image.indexOf(";")),
      content: [{ type: "image", image: file.image }] })
  } else {
    const preview = libraryFile(undefined, file.name, file)
    checkSize(preview.size, used)
    await aui.composer.addAttachment(preview)
  }
}

export function attachmentBytes(files: readonly Attachment[], before?: string) {
  let bytes = 0
  for (const file of files) {
    if (file.id === before) break
    if (file.status.type === "incomplete") continue
    if ("fileSize" in file && typeof file.fileSize === "number") {
      bytes += Math.max(file.fileSize, (file as { info?: DocumentInfo }).info?.scanBytes ?? 0)
    }
    else if (file.file) bytes += file.file.size
    else for (const part of file.content ?? []) {
      if (part.type === "text") bytes += new Blob([part.text]).size
      if (part.type === "image") bytes += Math.floor((part.image.replace(/=+$/, "").length - part.image.indexOf(",") - 1) * 3 / 4)
    }
  }
  return bytes
}

// 并行选择的扫描件完成顺序不固定，最后还要按整组压缩结果复核。
export function scanOverflow(files: readonly Attachment[]) {
  if (!files.some(file => (file as { info?: DocumentInfo }).info?.scanBytes)) return ""
  const bytes = attachmentBytes(files)
  return bytes > requestLimit()
    ? `单次提问的附件合计上限为 ${site.maxQuestionMB} MB，含扫描页已用 ${bytes.toLocaleString("zh-CN")} 字节。请移除部分附件。`
    : ""
}

export const imageTypes =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,.png,.jpg,.jpeg,.webp,.gif,.avif"
export const documentTypes = [
  documents.accept,
  "text/*",
  "application/pdf",
  wordType,
  ".pdf,.docx",
  ".txt,.md,.mdx,.markdown,.csv,.tsv,.json,.jsonl,.log,.xml,.yaml,.yml,.toml,.ini,.tex,.bib",
  ".js,.jsx,.ts,.tsx,.mjs,.cjs,.html,.htm,.css,.scss,.vue,.svelte,.py,.ipynb,.r,.rb,.rs,.go",
  ".java,.kt,.scala,.swift,.php,.c,.cpp,.cc,.h,.hpp,.cs,.m,.sql,.sh,.bash,.ps1,.lua,.dart",
].join(",")

export async function readDocument(file: File, signal: AbortSignal, vision = false,
  direct?: (pages: number) => boolean): Promise<DocumentResult> {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const { readPdf } = await import("./pdf")
    return readPdf(file, signal, vision, direct)
  }
  const word = file.type === wordType || /\.docx$/i.test(file.name)
  const decoded = word ? undefined : await documentText(file)
  const body = decoded?.body ?? await (await import("./docx")).readDocx(file)
  signal.throwIfAborted()
  if (!body.trim()) throw new AttachmentError("没有提取到文字，请选择有文字的文件。")
  const characters = countCharacters(body)
  const percent = characters <= textLimit() ? undefined : decoded
    ? percentage(decoded.prefixBytes(), file.size) : percentage(textLimit(), characters)
  return { text: limitText(body), info: { characters, percent } }
}

async function documentText(file: File) {
  const bytes = new Uint8Array(await file.slice(0, (textLimit() + 1) * 4 + 3).arrayBuffer())
  const options = { stream: bytes.length < file.size }
  const little = bytes[0] === 0xff && bytes[1] === 0xfe
  const big = bytes[0] === 0xfe && bytes[1] === 0xff
  let encoding = little ? "utf-16le" : big ? "utf-16be" : "utf-8"
  let body: string
  try { body = new TextDecoder(encoding, { fatal: !little && !big }).decode(bytes, options) }
  catch {
    encoding = "gb18030"
    body = new TextDecoder(encoding).decode(bytes, options)
  }
  function prefixBytes() {
    // 备读的字节不计入比例。GB18030 的双字节和四字节编码不能用 UTF-8 反推。
    if (encoding === "gb18030") {
      let end = 0
      for (let n = 0, limit = textLimit(); n < limit && end < bytes.length; n++) {
        end += bytes[end] < 0x81 ? 1 : bytes[end + 1] >= 0x30 && bytes[end + 1] <= 0x39 ? 4 : 2
      }
      return Math.min(end, bytes.length)
    }
    const prefix = Array.from(body).slice(0, textLimit()).join("")
    if (little || big) return prefix.length * 2 + 2
    const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191
    return new TextEncoder().encode(prefix).length + (bom ? 3 : 0)
  }
  return { body, prefixBytes }
}

function prepareFiles(
  accept: string,
  base: SimpleImageAttachmentAdapter | SimpleTextAttachmentAdapter,
  prepare: (file: File, signal: AbortSignal, stored: boolean, used: number) => Promise<Prepared>,
  modelName: () => string | undefined,
): AttachmentAdapter {
  const operations = new Map<string, AbortController>()
  return {
    accept,
    async *add({ file }) {
      const composer = activeComposer
      const thread = composer?.thread()
      const preview = previews.get(file)
      const account = thread && !preview?.previewOnly ? getAccountId() : undefined
      const pending = await base.add({ file })
      const controller = new AbortController()
      operations.set(pending.id, controller)
      const stopWatching = account && onHistoryRemoval(account, thread, () => controller.abort())
      let files: typeof import("@/lib/files") | undefined
      try {
        yield { ...pending, status: { type: "running", reason: "uploading", progress: 0 } }
        controller.signal.throwIfAborted()
        // 多选会并行进入此处，只统计排在当前文件之前的附件，按压缩和截断前的字节数计算。
        const used = attachmentBytes(composer?.attachments() ?? [], pending.id)
        files = await import("@/lib/files")
        controller.signal.throwIfAborted()
        files.checkSize(file.size, used)
        const original = account && await files.prepareOriginal(account, file)
        controller.signal.throwIfAborted()
        const prepared = preview ?? await prepare(file, controller.signal, !!account, used)
        controller.signal.throwIfAborted()
        const info = prepared.info && { ...prepared.info }
        if (info?.pages) {
          const model = modelName()
          info.reason = supportsPdf(model) && supportsImages(model)
            ? pdfLimitReason(file.size, info.pages, info.scanned) || undefined : undefined
          if (info.scanBytes) files.checkQuestionSize(info.scanBytes, attachmentBytes(composer?.attachments() ?? [], pending.id))
        }
        const content = prepared.content ?? (await base.send({ ...pending, file: prepared.file }, { signal: controller.signal })).content
        controller.signal.throwIfAborted()
        if (account && getAccountId() !== account) return
        const fileId = original && thread ? await files.saveDraft(account, thread, pending.id, original) : undefined
        if (controller.signal.aborted) {
          if (account) await files.removeDraft(account, pending.id)
          return
        }
        const ready = {
          ...pending,
          fileId, fileSize: file.size,
          info,
          file: prepared.file,
          contentType: base === images ? prepared.file.type : pending.contentType,
          content,
        }
        yield ready
      } catch (error) {
        if (controller.signal.aborted) return
        const message =
          error instanceof AttachmentError || (files && error instanceof files.FileProblem)
            ? error.message
            : base === images
              ? "无法读取图片，请换一张 PNG、JPEG 或 WebP 图片。"
              : "文件读取失败，请检查文件或刷新后再试。"
        const limit = files && error instanceof files.FileProblem ? error.limit : undefined
        yield { ...pending, ...limit && { limit }, status: { type: "incomplete", reason: "error", message } }
      } finally {
        if (stopWatching) stopWatching()
        operations.delete(pending.id)
      }
    },
    async send(attachment: PendingAttachment, options) {
      options?.signal?.throwIfAborted()
      // 历史消息只带原件编号、大小和处理后的内容块。
      const { file: _file, content, ...rest } = attachment
      if (!content) {
        throw new AttachmentError(
          attachment.status.type === "incomplete" ? attachment.status.message : "附件尚未处理完成。",
        )
      }
      return { ...rest, status: { type: "complete" }, content }
    },
    async remove(attachment) {
      operations.get(attachment.id)?.abort()
      const account = getAccountId()
      if (account && "fileId" in attachment && attachment.fileId) {
        const files = await import("@/lib/files")
        await files.removeDraft(account, attachment.id).catch(() => { throw new Error(files.storageError) })
      }
      await base.remove()
    },
  }
}

export function createAttachmentAdapter(modelName: () => string | undefined): AttachmentAdapter {
  const text = prepareFiles(documentTypes, documents, async (file, signal, stored, used) => {
    const model = modelName()
    const result = await readDocument(file, signal, supportsImages(model), pages =>
      nativeFilesWired && stored && supportsPdf(model) && !pdfLimitReason(file.size, pages) &&
      base64Size(file.size) + used <= requestLimit())
    if (result.images) return {
      file, info: result.info,
      content: result.images.map(image => ({ type: "image", image, filename: file.name })),
    }
    return { file: new File([result.text || "扫描件没有文字层，未提供可读取的页面。"], file.name, { type: "text/plain" }), info: result.info }
  }, modelName)
  const image = prepareFiles(imageTypes, images, async (file, signal) => {
    if (!supportsImages(modelName())) throw new AttachmentError(noImages)
    return { file: await compressImage(file, signal) }
  }, modelName)
  const composite = new CompositeAttachmentAdapter([image, text])
  return {
    get accept() {
      return supportsImages(modelName()) ? composite.accept : text.accept
    },
    add: (state) => composite.add(state),
    async send(attachment, options) {
      const info = (attachment as { info?: DocumentInfo }).info
      if (info?.scanned && !supportsImages(modelName())) throw new AttachmentError(emptyPdf)
      if (info?.scanPages) {
        const problem = scanOverflow(activeComposer?.attachments() ?? [])
        if (problem) throw new AttachmentError(problem)
      }
      if (attachment.type === "image" && !supportsImages(modelName())) throw new AttachmentError(noImages)
      return composite.send(attachment, options)
    },
    remove: (attachment) => composite.remove(attachment),
  }
}
