import type { ThreadMessage } from "@assistant-ui/react"
import type { DocumentMeta } from "@/features/attachments/limits"
import { checkCodeDownload } from "../download"
import { forThread, loadArtifact, updateArtifacts, validateText } from "../store"
import { fileKind, nameTaken, refOf, unavailable, versionOf, type Artifact, type FileDecision, type FileScope } from "../types"

export const stale = "基础版本或审查决定已变化。请重新打开文件后核对。"
export const missing = "请先选择需要审查的代码文件。"
export const partial = "文件内容不完整，请缩短后重新上传。"
export type SourceFile = { id: string; name: string; text: string }
export type Changes = { files: SourceFile[]; messageId: string; group: string }

// 本轮没有代码附件，也没有选择文件夹时返回 undefined，按新写代码处理。
export function selectedSources(messages: readonly ThreadMessage[], local?: SourceFile[]) {
  const files: SourceFile[] = []
  const seen = new Set<string>()
  for (const [index, attachment] of (messages.at(-1)?.attachments ?? []).entries()) {
    const name = attachment.name.normalize("NFC")
    const part = attachment.content.find(c => c.type === "text")
    if (!part || fileKind(name) !== "code") continue
    if ((attachment as DocumentMeta).info?.percent !== undefined) throw new Error(partial)
    if (seen.has(name.toLowerCase())) throw new Error(nameTaken)
    seen.add(name.toLowerCase())
    // 只剥掉 SimpleTextAttachmentAdapter 添加的最外层包装，正文内的同名标签保留。
    const wrapped = /^<attachment name="[^"\n]*">\n([\s\S]*)\n<\/attachment>$/.exec(part.text)
    const text = wrapped?.[1] ?? part.text
    validateText(text)
    files.push({ id: "F" + (index + 1), name, text })
  }
  for (const file of local ?? []) {
    if (fileKind(file.name) !== "code") continue
    if (seen.has(file.name.toLowerCase())) throw new Error(nameTaken)
    seen.add(file.name.toLowerCase())
    files.push(file)
  }
  return files.length || local ? files : undefined
}

export function proposedText(file: Artifact) {
  if (!file.review || !file.group) throw new Error(unavailable)
  return file.review.content
}

export function chosenText(file: Artifact) {
  const proposed = proposedText(file)
  if (file.version !== file.review!.base) throw new Error(stale)
  if (file.review!.decision === "kept" && proposed !== undefined) return proposed
  return versionOf(file, file.version).text
}

export async function groupFiles(scope: FileScope, group: string) {
  const files = (await forThread(scope)).filter(f => f.group === group)
  if (!files.length) throw new Error(unavailable)
  const data = await Promise.all(files.map(f => loadArtifact(scope, f.id)))
  if (data.some(f => f.group !== group || !f.review)) throw new Error(unavailable)
  return data
}

export async function propose(scope: FileScope, { files, group, messageId }: Changes, source: string, content: string) {
  if (!source || !files.some(f => f.id === source)) throw new Error(unavailable)
  const size = validateText(content)
  return updateArtifacts(scope, async directory => {
    const existing = directory.files.filter(f => f.threadId === scope.threadId && f.group === group)
    const records: Artifact[] = []
    for (const item of files) {
      const entry = existing.find(f => f.name === item.name)
      const current: Artifact | undefined = entry ? await directory.read(entry.id) : {
        id: crypto.randomUUID(), name: item.name, kind: fileKind(item.name), threadId: scope.threadId, messageId,
        version: 1, group, size: validateText(item.text),
        versions: [{ version: 1, by: "user", text: item.text, created: Date.now() }],
        review: { source: item.id, base: 1, revision: 0, decision: "pending" },
      }
      if (!current?.review || current.group !== group || current.threadId !== scope.threadId || current.review.source !== item.id ||
          current.version !== 1 || versionOf(current, 1).text !== item.text) throw new Error(stale)
      if (item.id === source) {
        if (current.review.decision !== "pending" || current.review.content !== undefined) throw new Error(stale)
        if (content === item.text) throw new Error("文件内容没有变化。")
        current.review.content = content
        current.size += size
        current.review.revision++
      }
      if (!entry || item.id === source) directory.write(current)
      records.push(current)
    }
    return records.map(refOf)
  })
}

// 选择仅改变本机副本的有效内容。以审查序号和不可变基础版本共同防止旧标签页覆盖新决定。
export async function decide(scope: FileScope, expected: Artifact, decision: FileDecision) {
  return updateArtifacts(scope, async directory => {
    const file = await directory.read(expected.id)
    if (!file?.review || file.threadId !== scope.threadId || file.group !== expected.group ||
        file.review.content === undefined || !expected.review) throw new Error(unavailable)
    if (file.review.base !== file.version || file.version !== expected.version ||
        file.review.revision !== expected.review.revision ||
        file.review.decision !== expected.review.decision ||
        (file.review.decision === "pending") === (decision === "pending")) throw new Error(stale)
    file.review.decision = decision
    file.review.revision++
    directory.write(file)
    return file
  })
}

export async function bundle(files: Artifact[], onlyKept: boolean) {
  const { default: Zip } = await import("jszip")
  const pkg = new Zip()
  let count = 0
  for (const file of files) {
    if (onlyKept && file.review?.decision !== "kept") continue
    if (fileKind(file.name) !== "code" || pkg.file(file.name)) throw new Error(unavailable)
    const text = chosenText(file)
    checkCodeDownload(file.name, text)
    pkg.file(file.name, text, { createFolders: false })
    count++
  }
  if (!count) throw new Error(missing)
  return pkg.generateAsync({ type: "blob", compression: "DEFLATE" })
}
