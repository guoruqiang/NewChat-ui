import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import type { Format } from "./content"

const mime = { docx: "wordprocessingml.document", xlsx: "spreadsheetml.sheet", pptx: "presentationml.presentation" }

export async function officeFile(format: Format, text: string, draftName: string) {
  const key = getSession()?.apiKey
  if (format !== "xlsx") text = redactCredentials(text, key)
  const bytes = format === "docx" ? await (await import("./word")).word(text) :
    format === "pptx" ? await (await import("./presentation")).presentationFile(text) :
      await (await import("./workbook")).workbookFile(text)
  const base = draftName.split("/").at(-1)!.replace(/(?:\.slides)?\.[^.]+$/i, "")
  const type = "application/vnd.openxmlformats-officedocument." + mime[format]
  return new File([new Uint8Array(bytes)], redactCredentials(base, key) + "." + format, { type })
}
