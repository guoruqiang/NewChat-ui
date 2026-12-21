// 文件名里的 * 只跨字符，独立的 ** 可跨任意层目录。逐段匹配，不把用户输入当正则。
function matches<T>(parts: T[], pattern: T[], star: T, same: (a: T, b: T) => boolean) {
  let i = 0, j = 0, wildcard = -1, retry = 0
  while (i < parts.length) {
    if (pattern[j] === star) {
      wildcard = j++
      retry = i
    } else if (j < pattern.length && same(parts[i], pattern[j])) {
      i++
      j++
    } else if (wildcard < 0) return false
    else {
      i = ++retry
      j = wildcard + 1
    }
  }
  return pattern.slice(j).every(s => s === star)
}

export function gitignore(text: string) {
  const rules = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#")).map(line => {
    const path = line.replace(/^!/, "").replace(/\/$/, "")
    const parts = path.replace(/^\//, "").split("/")
    if (!path.includes("/")) parts.unshift("**")
    return { parts, directory: line.endsWith("/"), ignore: !line.startsWith("!") }
  }).reverse()
  return (name: string) => {
    const parts = name.split("/")
    for (const rule of rules) {
      for (let n = parts.length - Number(rule.directory); n > 0; n--) {
        if (matches(parts.slice(0, n), rule.parts, "**", (value, pattern) =>
          pattern.includes("*") ? matches([...value], [...pattern], "*", (a, b) => a === b) : pattern === value)) return rule.ignore
      }
    }
    return false
  }
}
