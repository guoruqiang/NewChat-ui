"use client"

import { useT } from "@/i18n"
import { useContext, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState, type FC } from "react"
import { XIcon } from "lucide-react"
import { useImageSupport, noImages } from "@/features/attachments/models"
import { emptyPdf, type DocumentMeta } from "@/features/attachments/limits"
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react"
import { useComposerAddAttachment } from "@assistant-ui/core/react"
import { openComposerFilePicker } from "@assistant-ui/core/internal"
import { documentTypes, imageTypes, registerComposer, scanOverflow } from "@/features/attachments/adapter"
import { FileNotice, type FileAlert } from "@/features/attachments/file-notice"
import { requestScan } from "@/lib/image-progress"
import { historyErrors, onHistoryRemoval } from "@/lib/storage"
import { getAccountId } from "@/lib/api/session"
import { composerResets, ThreadSwitchContext } from "./thread-switch"
import { ComposerAttachments as AttachmentList } from "./attachment.shared"

export { UserMessageAttachments } from "./attachment.shared"

const unsavedReply = "回答还没存到本机。请清理存储空间后重试。"

function AttachmentNotice({ vision }: { vision: boolean }) {
  const t = useT()
  const aui = useAui()
  const [problem, setProblem] = useState<FileAlert>("")
  // 超限时输入框里已有的附件编号。之后加入的附件不在其中，说明用户重新选了文件。
  const limitBatch = useRef<Set<string>>(undefined)
  const rejected = useAuiState(s => s.composer.attachments.find(a =>
    a.status.type === "incomplete" && (a as DocumentMeta).limit))
  useAuiEvent("composer.send", () => setProblem(""))
  useEffect(() => {
    const show = (event: Event) => setProblem((event as CustomEvent).detail === "unsaved" ? unsavedReply
      : "本机记录保存失败，请检查浏览器存储权限和剩余空间。")
    const clear = () => setProblem("")
    historyErrors.addEventListener("error", show)
    composerResets.addEventListener("reset", clear)
    return () => {
      historyErrors.removeEventListener("error", show)
      composerResets.removeEventListener("reset", clear)
    }
  }, [])
  // 并行多选时客户端列表要到下一次渲染才更新，直接从运行时读取。
  const queued = () => (aui.composer.__internal_getRuntime?.() ?? aui.composer).getState().attachments
  const failed = useAuiState((s) => {
    const attachment = s.composer.attachments.find((a) => a.status.type === "incomplete")
    if (attachment?.status.type !== "incomplete") return
    return attachment
  })
  const hasImage = useAuiState((s) => s.composer.attachments.some((a) => a.type === "image"))
  const hasScan = useAuiState(s => s.composer.attachments.some(a =>
    a.type === "document" && ((a as DocumentMeta).info?.scanned || a.content?.some(p => p.type === "image"))))
  // 上游先发布附件列表，之后才发错误事件。等提示已记录本批编号再移除，避免取消事件。
  useEffect(() => {
    if (typeof problem !== "object" || !rejected || !limitBatch.current?.has(rejected.id)) return
    void aui.composer.attachment({ id: rejected.id }).remove().catch(() => setProblem("文件处理失败，请移除后重新选择。"))
  }, [aui, rejected, problem])
  useAuiEvent("composer.attachmentAddError", (event) => {
    if (event.attachmentId) {
      const list = queued()
      const item = list.find(a => a.id === event.attachmentId)
      const limit = (item as DocumentMeta | undefined)?.limit
      if (limit) {
        limitBatch.current = new Set(list.map(a => a.id))
        setProblem({ name: item?.name, limit })
      }
      return
    }
    if (event.contentType?.startsWith("image/") && !vision) {
      setProblem("当前模型不支持图片，请切换到支持图片的模型。")
      return
    }
    setProblem(
      "不支持此文件格式。请选择文本、代码、CSV、PDF 或 Word（.docx）文件。" +
        (vision ? "图片可用 PNG、JPEG、WebP、GIF 或 AVIF。" : ""),
    )
  })
  // 同一批多选里的其他文件加入时保留超限提示，之后再选的文件加入时清除。
  useAuiEvent("composer.attachmentAdd", () => {
    const later = queued().some(a => !limitBatch.current?.has(a.id))
    setProblem(previous => typeof previous === "object" && !later ? previous : "")
  })

  const overflow = useAuiState(s => scanOverflow(s.composer.attachments))
  const error = failed?.status.type === "incomplete"
    ? failed.status.message ?? "文件处理失败，请移除后重新选择。"
    : overflow || (!vision && hasScan ? emptyPdf : hasImage && !vision ? noImages : problem)
  // 同批另一份文件处理失败时，两条提示都要看得到。超限的文件会自动移除，不重复显示。
  const limited = error !== problem && typeof problem === "object" && !(failed as DocumentMeta | undefined)?.limit ? problem : undefined
  return (
    <>
      {error && (
        <div role="alert" className="text-destructive flex items-start gap-2 px-2 text-sm wrap-anywhere">
          {failed && failed.name + "  "}<div className="min-w-0"><FileNotice message={error} overflow={!!overflow} />{limited && <p><FileNotice message={limited} /></p>}</div>
          {error === unsavedReply && <button type="button" className="hover:bg-muted shrink-0 rounded-full border px-3 py-0.5"
            onClick={() => { setProblem(""); requestScan() }}>{t("重试")}</button>}
          {error === problem && (
            <button
              type="button"
              aria-label={t("关闭附件提示")}
              onClick={() => setProblem("")}
              className="ml-auto shrink-0 rounded-full p-1 hover:bg-muted"
            >
              <XIcon className="size-4" />
            </button>
          )}
        </div>
      )}
    </>
  )
}

export const ComposerAttachments: FC<{ className?: string }> = ({ className }) => {
  const model = useAuiState((s) => s.modelContext.modelName)
  const thread = useAuiState((s) => s.threads.mainThreadId)
  const vision = useImageSupport(model)
  const enabled = useAuiState((s) => s.thread.capabilities.attachments)
  if (!enabled) return null
  return (
    <>
      <AttachmentList className={className} />
      <AttachmentNotice key={`${thread}-${model}-${vision}`} vision={vision} />
    </>
  )
}

// ComposerPrimitive.AddAttachment 会缓存模型选好前的 attachmentAccept。
// 沿用原组件的文件选择行为，打开窗口时按当前模型传入可选类型。
// 挂在输入框上，菜单在系统文件选择窗口返回前关闭也不会丢失这次选择。
export function useComposerFilePicker() {
  const t = useT()
  const aui = useAui()
  const persistent = useContext(ThreadSwitchContext) !== null
  useLayoutEffect(() => registerComposer({
    thread: () => persistent ? (aui.threads.item("main").getState().remoteId ?? aui.threads.getState().mainThreadId) : undefined,
    // 并行多选时客户端列表要到下一次渲染才更新，直接从运行时读取已排队的附件。
    attachments: () => (aui.composer.__internal_getRuntime?.() ?? aui.composer).getState().attachments,
  }), [aui, persistent])
  useEffect(() => {
    const account = getAccountId()
    if (account && persistent) return onHistoryRemoval(account, undefined, () => {
      void aui.composer.clearAttachments().catch(() => historyErrors.dispatchEvent(new Event("error")))
    })
  }, [aui, persistent])
  const { disabled, addAttachment } = useComposerAddAttachment()
  const model = useAuiState((s) => s.modelContext.modelName)
  const vision = useImageSupport(model)
  const scope = useRef(0)
  useInsertionEffect(
    () => () => {
      scope.current++
    },
    [aui.composer, aui.optional.threadListItem],
  )
  return {
    disabled: disabled || !model,
    label: !model || vision ? t("上传图片和文件") : t("上传文件（当前模型不支持图片）"),
    open: () => openComposerFilePicker({
      accept: vision ? `${imageTypes},${documentTypes}` : documentTypes,
      multiple: true,
      getScopeGeneration: () => scope.current,
      addAttachment,
    }),
  }
}
