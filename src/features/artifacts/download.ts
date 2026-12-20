import { downloadBlob } from "@/features/export/use-export-markdown"
import type { ArtifactRef } from "./types"

export async function downloadDraft(file: Pick<ArtifactRef, "name" | "kind">, text: string) {
  const name = file.name.split("/").at(-1)!
  const type = file.kind === "csv" ? "text/csv" : file.kind === "markdown" ? "text/markdown" : "text/plain"
  if (file.kind === "csv") {
    const { safeCsv } = await import("./office/content")
    text = safeCsv(text)
  }
  const bytes = file.kind === "csv" ? ["\ufeff", text] : [text]
  downloadBlob(new Blob(bytes, { type: type + ";charset=utf-8" }), name)
}
