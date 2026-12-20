import { getLanguage, useT } from "@/i18n"
import { fileText, limitMessage, type FileLimit } from "@/i18n/files"
import { site } from "@/config/site"

export type FileAlert = string | { limit: FileLimit; name?: string }

export function FileNotice({ message, overflow }: { message: FileAlert; overflow?: boolean }) {
  const t = useT()
  const limit = typeof message === "object"
  const name = limit && message.name ? message.name + (getLanguage() === "en" ? ": " : "：") : ""
  return <span>{name}{limit ? limitMessage(message.limit) : fileText(message)}
    {site.appUrl && (limit || overflow) && (
      <a className="ml-1 underline" href={site.appUrl} target="_blank" rel="noopener noreferrer">{t("大文件请使用 app")}</a>
    )}
  </span>
}
