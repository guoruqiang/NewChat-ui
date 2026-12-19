import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist"
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { site } from "@/config/site"
import { getFileDataURL } from "@assistant-ui/core/internal"
import { compressImage } from "./image"
import { AttachmentError, countCharacters, emptyPdf, limitText, percentage, textLimit, type DocumentResult } from "./limits"

GlobalWorkerOptions.workerSrc = pdfWorker

// 一些中文 PDF 依赖内置字符映射。只允许按文件名取打包在本站的映射。
const cMaps = import.meta.glob<string>("../../../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
})

const decoders = import.meta.glob<string>("../../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
})

class LocalPdfResources {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const url = kind === "cMapUrl" ? cMaps[`../../../node_modules/pdfjs-dist/cmaps/${filename}`] :
      kind === "wasmUrl" && decoders[`../../../node_modules/pdfjs-dist/wasm/${filename}`]
    if (!url) throw new Error("缺少本地 PDF 资源。")
    const response = await fetch(url)
    if (!response.ok) throw new Error("无法读取本地 PDF 资源。")
    return new Uint8Array(await response.arrayBuffer())
  }
}

async function renderScans(pdf: PDFDocumentProxy, name: string, signal: AbortSignal) {
  const images: string[] = []
  let scanBytes = 0
  const canvas = document.createElement("canvas")
  let visible = false
  for (let n = 1; n <= Math.min(pdf.numPages, site.maxScanPages); n++) {
    signal.throwIfAborted()
    const page = await pdf.getPage(n)
    try {
      signal.throwIfAborted()
      const { width, height } = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 1600 / Math.max(width, height) })
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const task = page.render({ canvas, viewport, background: "#ffffff" })
      const cancel = () => task.cancel()
      signal.addEventListener("abort", cancel, { once: true })
      try { await task.promise } finally { signal.removeEventListener("abort", cancel) }
      signal.throwIfAborted()
      // 空白页没有识别价值。保留扫描件中的空白分页，但不要把整份空 PDF 送给模型。
      if (!visible) {
        const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data
        visible = pixels.some(value => value < 245)
      }
      const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9))
      if (!image) throw new AttachmentError("扫描页转图片失败，请减少页数后再试。")
      const compressed = await compressImage(new File([image], name + "-" + n + ".jpg", { type: image.type }), signal)
      scanBytes += compressed.size
      images.push(await getFileDataURL(compressed, { signal }))
    } finally {
      page.cleanup()
      canvas.width = canvas.height = 0
    }
  }
  if (!visible) throw new AttachmentError(emptyPdf)
  return { images, scanBytes }
}

async function withPdf<T>(file: Blob, signal: AbortSignal, read: (pdf: PDFDocumentProxy) => Promise<T>) {
  const data = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const task = getDocument({
    data,
    useWorkerFetch: false,
    disableFontFace: true,
    BinaryDataFactory: LocalPdfResources,
    verbosity: 0,
  })
  const cancel = () => {
    void task.destroy()
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    return await read(await task.promise)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof AttachmentError) throw error
    if (error instanceof Error && error.name === "PasswordException") {
      throw new AttachmentError("PDF 受密码保护，请先解锁再上传。")
    }
    throw new AttachmentError("无法读取 PDF，请检查文件是否完整。")
  } finally {
    signal.removeEventListener("abort", cancel)
    if (!signal.aborted) await task.destroy()
  }
}

export function pdfPageCount(file: Blob, signal: AbortSignal) {
  return withPdf(file, signal, async pdf => pdf.numPages)
}

export function scanImages(file: Blob, name: string, signal: AbortSignal) {
  return withPdf(file, signal, pdf => renderScans(pdf, name, signal))
}

export function readPdf(file: File, signal: AbortSignal, vision = false,
  direct?: (pages: number) => boolean): Promise<DocumentResult> {
  return withPdf(file, signal, async pdf => {
    let text = ""
    let characters = 0
    const limit = textLimit()
    for (let index = 1; index <= pdf.numPages; index++) {
      signal.throwIfAborted()
      const page = await pdf.getPage(index)
      try {
        const { items } = await page.getTextContent()
        const body = items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join("")
          .trim()
        if (!body) continue
        const separator = characters ? "\n\n" : ""
        const prefix = body.slice(0, (limit + 1) * 2)
        text += separator + prefix
        const next = characters + separator.length + countCharacters(prefix)
        if (next > limit) {
          const readPages = characters + separator.length >= limit && index > 1 ? index - 1 : index
          return { text: limitText(text), info: { characters: limit, pages: pdf.numPages, readPages,
            percent: percentage(readPages, pdf.numPages) } }
        }
        characters = next
      } finally {
        page.cleanup()
      }
    }
    signal.throwIfAborted()
    const info = { characters, pages: pdf.numPages, scanned: !text }
    if (text) return { text: limitText(text), info }
    if (!vision) throw new AttachmentError(emptyPdf)
    if (direct?.(pdf.numPages)) return { text: "", info }
    const { images, scanBytes } = await renderScans(pdf, file.name, signal)
    return { text: "", images, info: { ...info, scanPages: images.length, scanBytes } }
  })
}
