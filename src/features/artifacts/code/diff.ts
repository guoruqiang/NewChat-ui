import type { Artifact } from "../types"
import type { DiffLine } from "./reviewable-diff"
import type { FileTreeNode } from "./file-tree"

const lines = (s: string) => s ? s.split("\n") : []

// 先去除共同首尾，再在有限规模的中段求最长公共子序列。超出预算的中段按整段替换展示。
export function walkDiff(a: string[], b: string[], push: (kind: DiffLine["kind"], text: string) => void) {
  let start = 0
  let end = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  for (const line of a.slice(Math.max(0, start - 3), start)) push("context", line)
  const left = a.length - start - end
  const right = b.length - start - end
  if (!left || !right || left * right > 1_000_000) {
    for (let i = 0; i < left; i++) push("removed", a[start + i])
    for (let i = 0; i < right; i++) push("added", b[start + i])
  } else {
    const stride = right + 1
    const table = new Uint32Array((left + 1) * stride)
    for (let i = left - 1; i >= 0; i--) for (let j = right - 1; j >= 0; j--) {
      const p = i * stride + j
      table[p] = a[start + i] === b[start + j] ? 1 + table[p + stride + 1] : Math.max(table[p + 1], table[p + stride])
    }
    let i = 0
    let j = 0
    while (i < left || j < right) {
      const p = i * stride + j
      if (i < left && j < right && a[start + i] === b[start + j]) {
        push("context", a[start + i++])
        j++
      } else if (j >= right || i < left && table[p + stride] >= table[p + 1]) push("removed", a[start + i++])
      else push("added", b[start + j++])
    }
  }
  for (let i = 0; i < Math.min(3, end); i++) push("context", a[a.length - end + i])
  const first = Math.max(1, start - 2)
  const range = `@@ -${first},${left + Math.min(3, start) + Math.min(3, end)} +${first},${right + Math.min(3, start) + Math.min(3, end)} @@`
  return { first, range }
}

const pageSize = 400
export function diff(before: string, after: string, page = 0) {
  const a = lines(before)
  const b = lines(after)
  let additions = 0
  let deletions = 0
  const result: DiffLine[] = []
  let total = 0
  const offset = page * pageSize
  const push = (kind: DiffLine["kind"], text: string) => {
    if (total++ >= offset && result.length < pageSize) result.push({ kind, text })
    if (kind === "added") additions++
    if (kind === "removed") deletions++
  }
  const { range } = walkDiff(a, b, push)
  return { lines: result, pages: Math.max(1, Math.ceil(total / pageSize)), range, additions, deletions }
}

export function tree(files: Artifact[], current?: string, page = 0) {
  const folders = new Set<string>()
  const nodes: FileTreeNode[] = []
  const changes = new Map<string, ReturnType<typeof diff>>()
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    const parts = file.name.split("/")
    const name = parts.pop()!
    for (let i = 0; i < parts.length; i++) {
      const path = parts.slice(0, i + 1).join("/") + "/"
      if (!folders.has(path)) nodes.push({ name: parts[i], kind: "folder", depth: i, path })
      folders.add(path)
    }
    const change = file.review?.content !== undefined ? diff(file.versions[0].text, file.review.content, file.name === current ? page : 0) : undefined
    if (change) changes.set(file.name, change)
    nodes.push({ name, path: file.name, depth: parts.length, kind: "file", additions: change?.additions, deletions: change?.deletions,
      decision: change ? file.review?.decision : undefined })
  }
  return { nodes, changes }
}
