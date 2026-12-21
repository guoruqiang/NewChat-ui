import { fileKind, unavailable } from "../types"
import { walkDiff } from "./diff"

// 让行尾参与比较。CRLF 原样保留，最后一行有无换行也构成一次修改。
const lines = (text?: string) => text ? text.split(/(?<=\n)/) : []

export function patch(name: string, before: string | undefined, after: string | undefined) {
  if (fileKind(name) !== "code") throw new Error(unavailable)
  if (before === after) return ""
  const tab = name.includes(" ") ? "\t" : ""
  let result = `diff --git a/${name} b/${name}\n`
  if (before === undefined || after === undefined) {
    result += `${before === undefined ? "new" : "deleted"} file mode 100644\n`
    if (!before && !after) return result
  }
  result += "--- " + (before === undefined ? "/dev/null" : "a/" + name + tab) + "\n"
  result += "+++ " + (after === undefined ? "/dev/null" : "b/" + name + tab) + "\n"
  const hunks: { old: number; next: number; removed: number; added: number; body: string }[] = []
  let old = 0, next = 0, removed = 0, added = 0, gap = 0
  let body = ""
  const context: string[] = []
  const flush = () => {
    const suffix = context.slice(0, 3)
    removed += suffix.length
    added += suffix.length
    hunks.push({ old, next, removed, added, body: body + suffix.join("") })
    old += removed + gap - 6
    next += added + gap - 6
    removed = added = 0
    body = ""
  }
  const { first } = walkDiff(lines(before), lines(after), (kind, text) => {
    const line = (kind === "context" ? " " : kind === "added" ? "+" : "-") + text +
      (text.endsWith("\n") ? "" : "\n\\ No newline at end of file\n")
    if (kind === "context") {
      gap++
      if (gap > 6) context.splice(3, 1)
      context.push(line)
      return
    }
    if (gap > 6) {
      flush()
      context.splice(0, 3)
    }
    body += context.join("") + line
    removed += context.length + Number(kind === "removed")
    added += context.length + Number(kind === "added")
    gap = context.length = 0
  })
  flush()
  for (const h of hunks) {
    const from = first + h.old - Number(!h.removed), to = first + h.next - Number(!h.added)
    result += `@@ -${from},${h.removed} +${to},${h.added} @@\n` + h.body
  }
  return result
}
