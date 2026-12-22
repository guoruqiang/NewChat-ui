import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import { downloadBlob } from "@/features/export/use-export-markdown"
import type { ArtifactRef } from "./types"

export const codeCredential = "代码包含密钥，已取消下载。"

// 代码必须与用户审查的版本一致，不能静默替换片段。
export function checkCodeDownload(name: string, text: string) {
  const key = getSession()?.apiKey
  if (name !== redactCredentials(name, key) || text !== redactCredentials(text, key)) throw new Error(codeCredential)
}

export async function downloadDraft(file: Pick<ArtifactRef, "name" | "kind">, text: string) {
  const key = getSession()?.apiKey
  if (file.kind === "code") checkCodeDownload(file.name, text)
  else if (file.kind !== "csv") text = redactCredentials(text, key)
  const name = redactCredentials(file.name.split("/").at(-1)!, key)
  const type = file.kind === "csv" ? "text/csv" : file.kind === "markdown" ? "text/markdown" : "text/plain"
  if (file.kind === "csv") {
    const { safeCsv } = await import("./office/content")
    text = safeCsv(text, key)
  }
  const bytes = file.kind === "csv" ? ["\ufeff", text] : [text]
  downloadBlob(new Blob(bytes, { type: type + ";charset=utf-8" }), name)
}
