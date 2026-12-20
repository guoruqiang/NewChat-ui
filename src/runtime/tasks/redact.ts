// 任务记录、历史备份和当前分支的 Markdown 都在写出前处理。保留普通参数和 task-title、mask-image 等标识。
export const credentialName = /^(?:api[-_]?key|(?:access|refresh|id)[-_]?token|token|authorization|password)$/i

export function redactCredentials(text: string, key?: string) {
  const hidden = "[已隐藏]"
  let safe = key ? text.replaceAll(key, hidden) : text
  if (key && safe.includes("%")) {
    const encoded = encodeURIComponent(key)
    if (encoded !== key) safe = safe.replaceAll(encoded, hidden)
  }
  return safe
    .replace(/(https?:\/\/)[^/\s?#<>"'\\@]+@/gi, "$1[已隐藏]@")
    .replace(/([?&#])([\w.%-]{1,64})=[^?&#\s"'<>\\)]+/g, (all, prefix, name) => {
      let field: string
      try { field = decodeURIComponent(name) } catch { return all }
      if (!credentialName.test(field)) return all
      return prefix + name + "=" + hidden
    })
    .replace(/\bsk-[A-Za-z0-9._/+=-]+/gi, hidden)
    .replace(/Bearer\s+[\w.+/=-]+/gi, "Bearer " + hidden)
}
