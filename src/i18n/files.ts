import { formatPhrase, getLanguage, localLabel, translate as t } from "."

export type FileLimit = { code: "file" | "message" | "storage"; max: string; size: string; used?: string }
const limits = {
  file: "单个文件上限为 {max}，当前文件大小为 {size}。",
  message: "单次提问的附件合计上限为 {max}，已添加 {used}，本次再加 {size}。",
  storage: "本账号原件存储上限为 {max}，已用 {used}，本次需要 {size}。请先在资料库删除不需要的原件。",
} as const

export function limitMessage(limit: FileLimit, display = true) {
  const key = limits[limit.code]
  const params = { ...limit, used: limit.used ?? "" }
  return display ? t(key, params) : formatPhrase(key, undefined, params)
}

export function fileText(text: string) {
  if (getLanguage() !== "en") return text
  const scan = /^单次提问的附件合计上限为 ([\d.]+) MB，含扫描页已用 ([\d,]+) 字节。请移除部分附件。$/.exec(text)
  if (scan) return t("单次提问的附件合计上限为 {max} MB，含扫描页已用 {bytes} 字节。请移除部分附件。", { max: scan[1], bytes: scan[2] })
  return text.split(/(?<=。)/).map(localLabel).join(" ").trimEnd()
}
