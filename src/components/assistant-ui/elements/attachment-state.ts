"use client"

import { useT } from "@/i18n"
import { fileText } from "@/i18n/files"
import { useAui, useAuiState } from "@assistant-ui/react"
import { useAttachmentSrc } from "@/components/layout/use-attachment-src"
import { useImageSupport, usePdfSupport } from "@/features/attachments/models"
import { scanOverflow } from "@/features/attachments/adapter"
import { documentNotice, type DocumentMeta } from "@/features/attachments/limits"

export function useAttachmentBlocked() {
  const model = useAuiState(s => s.modelContext.modelName)
  const vision = useImageSupport(model)
  return useAuiState((s) =>
    !!scanOverflow(s.composer.attachments) || s.composer.attachments.some(
      (attachment) =>
        attachment.status.type === "incomplete" ||
        attachment.status.type === "running" ||
        (!vision && (attachment.type === "image" || (attachment as DocumentMeta).info?.scanned ||
          attachment.content?.some(p => p.type === "image"))),
    ),
  )
}

export function useAttachmentState() {
  const t = useT()
  const aui = useAui()
  const isComposer = aui.attachment.source !== "message"
  const model = useAuiState(s => s.modelContext.modelName)
  const vision = useImageSupport(model)
  const direct = usePdfSupport(model) && vision
  const notice = useAuiState(s => documentNotice(s.attachment as DocumentMeta, direct, isComposer))
  const src = useAttachmentSrc()

  const isImage = useAuiState((s) => s.attachment.type === "image")
  const name = useAuiState((s) => s.attachment.name)
  const typeLabel = useAuiState((s) => {
    const type = s.attachment.type
    switch (type) {
      case "image":
        return "图片"
      case "document":
        return "文档"
      default:
        return "文件"
    }
  })

  // An attachment on a submission is still being prepared, whether or not the
  // adapter reports progress while it uploads.
  const uploadState = useAuiState((s) =>
    s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
      ? "error"
      : s.attachment.status.type === "running" ||
          (s.optional.message?.submission !== undefined && s.attachment.status.type !== "complete")
        ? "uploading"
        : undefined,
  )
  const isUploading = uploadState === "uploading"
  const isError = uploadState === "error"

  const errorMessage = useAuiState((s) =>
    s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
      ? (s.attachment.status.message ?? "文件处理失败，请移除后重新选择。")
      : undefined,
  )

  return {
    isComposer,
    notice,
    src,
    isImage,
    name,
    typeLabel: t(typeLabel),
    isUploading,
    isError,
    errorMessage: errorMessage && fileText(errorMessage),
  }
}
