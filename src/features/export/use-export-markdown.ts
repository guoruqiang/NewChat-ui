import { translate as t } from "@/i18n"
import { visibleText } from "@/components/assistant-ui/elements/citations"
import { getSession } from "@/lib/api/session"
import { quotedText } from "@/runtime/context"
import { redactCredentials } from "@/runtime/tasks/redact"
import { useAui, useAuiState, type AssistantClient, type QuoteInfo, type ThreadMessage } from "@assistant-ui/react"

function hasContent(message: ThreadMessage) {
  return message.role !== "system" && (
    !!message.attachments?.length || message.role === "user" && !!message.metadata.custom.quote ||
    message.content.some(part =>
      part.type === "image" || part.type === "file" || (part.type === "text" && part.text.trim() !== ""),
    )
  )
}

export function branchText(aui: AssistantClient) {
  const key = getSession()?.apiKey
  return aui.thread.getState().messages.filter(hasContent).map(message => {
    const text = aui.thread.message({ id: message.id }).getCopyText()
    const body = message.role === "user" ? quotedText(text, message.metadata.custom.quote as QuoteInfo | undefined) : visibleText(text)
    return { message, body: redactCredentials(body, key) }
  })
}

function attachmentLabel(name: string) {
  const file = name.split(/[\\/]/).pop()?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim()
  return t("附件") + " `" + (file || t("未命名文件")).replaceAll("`", "｀") + "`"
}

// 沿用 assistant-ui 的 ActionBarExportMarkdown 下载方式，改为导出当前分支。
export function downloadFile(content: string, extension: "md" | "json") {
  const type = extension === "md" ? "text/markdown" : "application/json"
  const blob = new Blob([content], { type: type + ";charset=utf-8" })
  downloadBlob(blob, `${t("对话记录")}-${Date.now()}.${extension}`)
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.rel = "noopener"
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 40_000)
  }
}

export function useExportMarkdown() {
  const aui = useAui()
  const canExport = useAuiState(s => s.thread.messages.some(hasContent))

  function exportMarkdown() {
    const messages = branchText(aui)
    if (!messages.length) return

    const key = getSession()?.apiKey
    const safe = (value: string) => redactCredentials(value, key)
    const title = aui.threads.item("main").getState().title?.trim()
    const heading = title && title !== "New Thread"
      ? safe(title).replace(/\s+/g, " ").replace(/[\\`*_<>[\]#~]/g, "\\$&")
      : t("对话记录")
    const sections = [`# ${heading}`]
    for (const { message, body } of messages) {
      sections.push(message.role === "user" ? "## " + t("用户") : t("## 助手"))
      if (body.trim()) sections.push(body)

      for (const part of message.content) {
        if (part.type === "source" && part.sourceType === "url") sections.push("<" + safe(part.url) + ">")
        if (part.type === "image" || part.type === "file") {
          sections.push(attachmentLabel(safe(part.filename || t(part.type === "image" ? "图片" : "文件"))))
        }
      }
      for (const file of message.attachments ?? []) {
        sections.push(attachmentLabel(safe(file.name)))
      }
    }
    downloadFile(sections.join("\n\n") + "\n", "md")
  }

  return { canExport, exportMarkdown }
}
