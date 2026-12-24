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
    .replace(/\bsk-[A-Za-z0-9._/+=-]+/gi, value => /^sk-SK(?:\.(?:[cm]?[jt]sx?|json|ya?ml|xml|po|properties|txt|md))?$/.test(value) ? value : hidden)
    .replace(/Bearer\s+[\w.+/=-]+/gi, "Bearer " + hidden)
    // 兼容工具输出中转义了一层的 JSON，保留字段名和引号。
    .replace(/((?<![\w-])(?:api[-_]?key|(?:access|refresh|id)[-_]?token|token|authorization|password)(?:\\?["'])?\s*[:=]\s*)(\\?["'`])(?:(?!\2)(?:\\.|[^\\\r\n]))+/gi, "$1$2" + hidden)
}

// 文件名整段命中规则时保留扩展名，否则备份无法识别类型，整份都导不回来。
export function redactName(name: string, key?: string) {
  const safe = redactCredentials(name, key)
  const suffix = /\.[a-z]{1,8}$/i.exec(name)?.[0] ?? ""
  return safe === name || safe.endsWith(suffix) ? safe : safe + suffix
}

// 来源和 Markdown 可以指向站外，含凭据时保留正文，禁止整个链接或图片地址。
export function credentialUrl(value: string, key?: string) {
  if (redactCredentials(value, key) !== value) return true
  try {
    const decoded = decodeURIComponent(value)
    return decoded !== value && redactCredentials(decoded, key) !== decoded
  } catch { return true }
}
