import { getMany } from "idb-keyval"
import { artifactKey, listArtifacts } from "@/lib/files"
import { chatStore } from "@/lib/storage"
import { record } from "@/runtime/tasks/plan"
import type { TaskState } from "@/runtime/tasks/state"
import { fileKind, refOf, versionOf, type Artifact, type Version } from "./types"
import { validateText } from "./store"

function check(value: unknown): asserts value {
  if (!value) throw new Error("对话备份格式不正确。")
}

export async function exportedArtifacts(account: string) {
  const index = await listArtifacts(account)
  return getMany<Artifact>(index.map(file => artifactKey(account, file.id)), chatStore)
}

type Message = { message: { id: string; role: string; content: unknown[] } }
function number(value: unknown) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  return value
}

/** 导入备份时重新编号。同步要在两台设备上保持同一个编号。 */
export function importArtifacts(value: unknown, threadId: string, messages: Message[], keep = false) {
  const renamed = (id: string) => keep ? id : crypto.randomUUID()
  const files = new Map<string, Artifact>()
  const names = new Set<string>()
  const groups = new Map<string, string>()
  const copies = new Map<Artifact, { id: string; version: number }>()
  if (value !== undefined) {
    check(Array.isArray(value))
    for (const object of value) {
      check(record(object))
      const { id, name, messageId, versions, copiedFrom } = object
      const { group, review } = object
      check(typeof id === "string" && !!id && !files.has(id) && typeof name === "string")
      check(group === undefined || typeof group === "string" && group && review !== undefined)
      const key = JSON.stringify([group, name.toLowerCase()])
      check(!names.has(key))
      check(typeof messageId === "string" && messages.some(m => m.message.id === messageId && m.message.role === "assistant"))
      check(Array.isArray(versions) && versions.length)
      names.add(key)
      const file: Artifact = { id: renamed(id), kind: fileKind(name), threadId, messageId, name, version: versions.length, size: 0, versions: [] }
      for (const v of versions) {
        check(record(v))
        const { version, text, by, created } = v
        const base = v.base === undefined ? undefined : number(v.base)
        const restoredFrom = v.restoredFrom === undefined ? undefined : number(v.restoredFrom)
        check(version === file.versions.length + 1 && typeof text === "string" && (version === 1 ? !base : base && base < version))
        check(by === "model" || by === "user" || by === "restore")
        check(by === "restore" ? restoredFrom && versionOf(file, restoredFrom).text === text : !restoredFrom)
        check(typeof created === "number" && Number.isFinite(new Date(created).getTime()))
        file.size += validateText(text)
        const validated: Version = { version, base, text, by, created, restoredFrom, conflict: !!base && base !== version - 1 }
        file.versions.push(validated)
      }
      if (review !== undefined) {
        check(record(review) && typeof group === "string" && !!group && file.kind === "code" && copiedFrom === undefined)
        const { source, content, decision, base, revision } = review
        check(typeof source === "string" && /^F[1-9]\d*$/.test(source) && base === 1 && typeof revision === "number" &&
          Number.isSafeInteger(revision) && revision >= 0 && (decision === "pending" || decision === "kept" || decision === "discarded"))
        check(typeof content === "string" || content === undefined && decision === "pending")
        if (!groups.has(group)) groups.set(group, renamed(group))
        file.group = groups.get(group)
        file.review = { source, content, base, decision, revision }
        if (content) file.size += validateText(content)
      }
      if (copiedFrom !== undefined) {
        check(record(copiedFrom) && typeof copiedFrom.id === "string" && copiedFrom.id !== id)
        copies.set(file, { id: copiedFrom.id, version: number(copiedFrom.version) })
      }
      files.set(id, file)
    }
  }
  for (const [file, source] of copies) {
    const original = files.get(source.id)
    check(original && source.version <= original.version)
    file.copiedFrom = { ...source, id: original.id }
  }
  // 只在同一份导入对话中解析引用。缺失的文件不会被映射到本机已有成果。
  for (const { message } of messages) for (const part of message.content) {
    if (!record(part) || part.type !== "data" || part.name !== "task") continue
    const state = part.data as TaskState
    state.artifacts = state.artifacts?.flatMap(ref => {
      const file = files.get(ref.id)
      if (!file) return []
      versionOf(file, ref.version)
      return [{ ...refOf(file), version: ref.version }]
    })
  }
  return [...files.values()]
}
