import { get, promisifyRequest } from "idb-keyval"
import { getAccountId } from "@/lib/api/session"
import { artifactKey, checkSpace, FileProblem, listArtifacts, storageError, usedBytes, withFiles } from "@/lib/files"
import { chatStore, prefixFor } from "@/lib/storage"
import { limits } from "@/runtime/tasks/state"
import { fileKind, nameTaken, tooLarge, unavailable, versionOf, type Artifact, type ArtifactIndex, type FileScope, type Version } from "./types"

const temporary = new Map<string, Map<string, Artifact>>()
const memoryKey = ({ account, threadId }: FileScope) => JSON.stringify([account, threadId])
export const forgetTemporary = (scope: FileScope) => { temporary.delete(memoryKey(scope)) }

let revision = 0
const events = new EventTarget()
let channel: BroadcastChannel | undefined
function invalidate() {
  revision++
  events.dispatchEvent(new Event("change"))
}
export function listen(callback: () => void) {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel("nwafu:artifacts")
      channel.onmessage = invalidate
    } catch { /* 仅在本页同步 */ }
  }
  events.addEventListener("change", callback)
  return () => events.removeEventListener("change", callback)
}
export const generation = () => revision

export type Change = {
  text: string; by: Version["by"]; name?: string; messageId?: string
  id?: string; base?: number; restoredFrom?: number; copiedFrom?: Artifact["copiedFrom"]
}
export function byteLength(text: string) {
  return new TextEncoder().encode(text).length
}

export function validateText(text: string) {
  const size = byteLength(text)
  if (size > limits.artifactBytes) throw new Error(tooLarge)
  if (text.includes("\0")) throw new Error("不支持二进制文件。")
  return size
}

function checkScope(scope: FileScope) {
  if (!scope.threadId || !scope.account || getAccountId() !== scope.account) throw new Error(unavailable)
}

export async function loadArtifact(scope: FileScope, id: string) {
  checkScope(scope)
  const file = scope.temporary ? temporary.get(memoryKey(scope))?.get(id) :
    await get<Artifact>(artifactKey(scope.account, id), chatStore)
  checkScope(scope)
  if (!file || file.id !== id || file.threadId !== scope.threadId) throw new Error(unavailable)
  return scope.temporary ? structuredClone(file) : file
}

export async function forThread(scope: FileScope): Promise<ArtifactIndex[]> {
  checkScope(scope)
  if (scope.temporary) return [...temporary.get(memoryKey(scope))?.values() ?? []]
  return (await listArtifacts(scope.account)).filter(f => f.threadId === scope.threadId)
}

// 版本只追加。并发修改产生两个拥有同一父版本的稿件，恢复旧版也产生新的版本。
function nextFile(scope: FileScope, change: Change, files: ArtifactIndex[], current?: Artifact) {
  const { by, text, base, id, restoredFrom, copiedFrom } = change
  const size = validateText(text)
  if (id !== undefined) {
    if (!current || current.id !== id || current.threadId !== scope.threadId || !base ||
        change.name && current.name !== change.name) throw new Error(unavailable)
    versionOf(current, base)
    const version = current.version + 1
    const previous = restoredFrom ? versionOf(current, restoredFrom) : undefined
    if (by === "restore" && previous?.text !== text) throw new Error(unavailable)
    const conflict = current.version !== base
    return { ...current, version, size: current.size + size, versions: [...current.versions,
      { version, text, base, by, created: Date.now(), conflict, restoredFrom }] } satisfies Artifact
  }
  if (!change.name || !change.messageId || base !== undefined) throw new Error(unavailable)
  const name = change.name.normalize("NFC")
  const kind = fileKind(name)
  if (files.some(f => f.threadId === scope.threadId && f.name.toLowerCase() === name.toLowerCase())) throw new Error(nameTaken)
  if (copiedFrom && !files.some(f => f.threadId === scope.threadId && f.id === copiedFrom.id &&
    copiedFrom.version >= 1 && copiedFrom.version <= f.version)) throw new Error(unavailable)
  return {
    id: crypto.randomUUID(), kind, name, threadId: scope.threadId, messageId: change.messageId,
    size, version: 1, versions: [{ version: 1, by, text, created: Date.now() }], copiedFrom,
  } satisfies Artifact
}

type Batch = {
  files: ArtifactIndex[]
  read(id: string): Promise<Artifact | undefined>
  write(file: Artifact): void
}

// 事务回调只读写本次目录，所有检查和保存使用同一快照，临时会话也在整批验证后才替换。
export async function updateArtifacts<T>(scope: FileScope, apply: (batch: Batch) => Promise<T>): Promise<T> {
  checkScope(scope)
  let saved: T
  if (scope.temporary) {
    const key = memoryKey(scope)
    const previous = temporary.get(key)
    const files = new Map(previous)
    saved = await apply({
      files: [...files.values()],
      read: async id => structuredClone(files.get(id)),
      write: file => { files.set(file.id, structuredClone(file)) },
    })
    checkScope(scope)
    if (previous !== temporary.get(key)) throw new Error(unavailable)
    checkSpace(0, usedBytes([...files.values()]))
    temporary.set(key, files)
  } else {
    saved = await withFiles(scope.account, async directory => {
      const raw = await promisifyRequest<string | undefined>(directory.store.get(prefixFor(scope.account) + "threads"))
      const threads: { remoteId: string }[] = JSON.parse(raw ?? "[]")
      if (!threads.some(t => t.remoteId === scope.threadId)) throw new Error(unavailable)
      const result = await apply({
        files: directory.artifacts,
        read: id => directory.artifact(id),
        write: file => {
          checkScope(scope)
          if (file.threadId !== scope.threadId) throw new Error(unavailable)
          directory.saveArtifact(file)
        },
      })
      return result
    }).catch(err => {
      if (err instanceof FileProblem || err instanceof Error && err.name === "Error") throw err
      throw new Error(storageError)
    })
  }
  invalidate()
  if (!scope.temporary) {
    try { channel?.postMessage(null) } catch { /* 其他标签页在重开文件时读取最新版本 */ }
  }
  return saved
}

export function saveArtifact(scope: FileScope, change: Change): Promise<Artifact> {
  return updateArtifacts(scope, async batch => {
    const current = change.id ? await batch.read(change.id) : undefined
    const file = nextFile(scope, change, batch.files, current)
    batch.write(file)
    return file
  })
}
