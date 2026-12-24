import { getLanguage, localLabel, translate as t } from "."

// 接口层、备份及旧会话继续使用原来的中文说明。只处理已知的本站提示，保留 HTTP 后的服务端原文。
export function notice(text: string) {
  if (getLanguage() !== "en" || !text) return text
  const group = "请检查 API 密钥是否有效、分组是否正确。"
  const suffix = text.startsWith("获取模型列表失败。") && text.endsWith(group)
  const body = suffix ? text.slice(0, -group.length) : text
  const at = body.search(/HTTP \d{3}\b/)
  if (at === 0) return text
  const hint = (at < 0 ? body : body.slice(0, at)).trim()
  return [hint.split(/(?<=。)/).map(localLabel).join(" "), at < 0 ? undefined : body.slice(at).trim(),
    suffix && localLabel(group)].filter(Boolean).join(" ")
}

export function activity(text: string) {
  if (getLanguage() !== "en") return text
  const format = /^渠道返回了 (\w+)，未返回 (\w+)。$/.exec(text)
  if (format) return t("渠道返回了 {actual}，未返回 {requested}。", { actual: format[1], requested: format[2] })
  const count = /^字数统计 · 共 (\d+) 个字符，去除空白后 (\d+) 个字符$/.exec(text)
  if (count) return t("字数统计") + " · " + t("共 {total} 个字符，去除空白后 {plain} 个字符", { total: count[1], plain: count[2] })
  if (text.startsWith("计算器 · ")) return t("计算器") + text.slice(3)
  for (const prefix of ["联网搜索不可用。独立搜索：", "自带搜索失败：", "独立搜索不可用：", "联网搜索不可用：", "图像生成不可用："] as const) {
    if (!text.startsWith(prefix)) continue
    const reason = text.slice(prefix.length)
    return t(prefix) + (prefix === "联网搜索不可用。独立搜索："
      ? reason.replace("。自带搜索：", t("。自带搜索：")).replace("。对话接口：", t("。对话接口："))
      : notice(reason))
  }
  return notice(text)
}
