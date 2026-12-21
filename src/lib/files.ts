import type { ThreadMessage } from "@assistant-ui/react"
import type { Project } from "./projects"
import type { DocumentInfo, DocumentMeta } from "@/features/attachments/limits"
import { translate } from "@/i18n"
import type { Artifact, ArtifactIndex } from "@/features/artifacts/types"
import { limitMessage, type FileLimit } from "@/i18n/files"
import { get, getMany, promisifyRequest } from "idb-keyval"
import { site } from "@/config/site"
import { getAccountId } from "./api/session"
import { loadScans, storeScans } from "@/features/attachments/scans"
import { chatStore, createChatStorage, onHistoryRemoval, prefixFor } from "./storage"

export type Original = {
  name: string
  type: string
  size: number
  addedAt: number
  sha256: string
  blob: Blob
}

export type FileEntry = Omit<Original, "blob"> & {
  id: string
  threads: string[]
  projects: string[]
  origin?: "upload" | "generated"
  generatedThreads?: string[]
}

const indexKey = (account: string) => prefixFor(account) + "files"
const blobKey = (account: string, id: string) => prefixFor(account) + "file:" + id
const artifactIndexKey = (account: string) => prefixFor(account) + "artifacts"
export const artifactKey = (account: string, id: string) => prefixFor(account) + "artifact:" + id
export const listArtifacts = async (account: string) => await get<ArtifactIndex[]>(artifactIndexKey(account), chatStore) ?? []
const MB = 1024 * 1024
// 只记录本页尚未发出的附件，避免删除一个引用时误删其他输入框还在用的文件。
const drafts = new Map<string, { account: string; thread: string; fileId: string }>()
export const storageError = "本机保存失败，请检查磁盘剩余空间、浏览器存储配额和权限后重试。"
export class FileProblem extends Error {
  readonly limit?: FileLimit

  constructor(reason: string | FileLimit) {
    super(typeof reason === "string" ? reason : limitMessage(reason, false))
    if (typeof reason === "object") this.limit = reason
  }

  get alert() {
    return this.limit ? { limit: this.limit } : this.message
  }
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + " B"
  return bytes < MB ? +(bytes / 1024).toFixed(2) + " KB" : +(bytes / MB).toFixed(2) + " MB"
}

export function checkSize(size: number, questionBytes?: number) {
  if (size > site.maxFileMB * MB) {
    throw new FileProblem({ code: "file", max: formatSize(site.maxFileMB * MB), size: formatSize(size) })
  }
  if (questionBytes !== undefined) checkQuestionSize(size, questionBytes)
}

export function checkQuestionSize(size: number, questionBytes: number) {
  if (questionBytes + size > site.maxQuestionMB * MB) {
    throw new FileProblem({ code: "message", max: formatSize(site.maxQuestionMB * MB), used: formatSize(questionBytes), size: formatSize(size) })
  }
}

export function usedBytes(files: { size: number }[]) {
  return files.reduce((total, file) => total + file.size, 0)
}

export function checkSpace(used: number, size: number) {
  if (used + size > site.maxStorageMB * MB) {
    throw new FileProblem({ code: "storage", max: formatSize(site.maxStorageMB * MB), used: formatSize(used), size: formatSize(size) })
  }
}

export async function listOriginals(account: string) {
  return await get<FileEntry[]>(indexKey(account), chatStore) ?? []
}

export type FileItem = {
  addedAt?: number
  imageId?: string; imageThread?: string
  name: string; text?: string; image?: string; fileId?: string; original?: FileEntry; sources: string[]; aliases?: string[]
  artifact?: ArtifactIndex; info?: DocumentInfo; scans?: string[]; generated?: boolean
}

export async function listFiles(account: string, projects: Project[]) {
  const { threads: all } = await createChatStorage(account).list()
  const locked = new Set(all.filter(t => t.custom?.locked).map(t => t.remoteId))
  const threads = all.filter(t => !t.custom?.locked)
  const originals = await listOriginals(account)
  const files: FileItem[] = originals.filter(f => f.projects.length || !f.threads.length || f.threads.some(id => !locked.has(id))).map(original => ({
    name: original.name, original, addedAt: original.addedAt, generated: original.origin === "generated", sources: [
      ...original.projects.map(id => translate("项目「{name}」", { name: projects.find(p => p.id === id)?.name || translate("未命名") })),
      ...original.threads.filter(id => !locked.has(id)).map(id => translate("对话「{name}」", { name: threads.find(t => t.remoteId === id)?.title || translate("未命名") })),
    ],
  }))
  const byId = new Map(files.map(f => [f.original!.id, f]))
  function preview(item: Omit<FileItem, "sources">, source: string) {
    const saved = item.fileId && byId.get(item.fileId)
    if (!saved) {
      files.push({ ...item, sources: [source] })
      return
    }
    if (item.name !== saved.name && !saved.aliases?.includes(item.name)) (saved.aliases ??= []).push(item.name)
    saved.text ??= item.text
    saved.image ??= item.image
    saved.info ??= item.info
    saved.scans ??= item.scans
  }
  for (const project of projects) {
    for (const file of project.files) preview(file, translate("项目「{name}」", { name: project.name }))
  }
  const records = await getMany<string>(threads.map(t => prefixFor(account) + "messages:" + t.remoteId), chatStore)
  for (const [index, record] of records.entries()) {
    if (!record) continue
    const source = translate("对话「{name}」", { name: threads[index].title || translate("未命名") })
    const raw = await loadScans(account, threads[index].remoteId, record)
    const { messages } = JSON.parse(raw) as { messages: { message: ThreadMessage }[] }
    for (const { message } of messages) {
      const addedAt = Date.parse(String(message.createdAt))
      for (const file of message.attachments ?? []) {
        const { fileId, info } = file as DocumentMeta
        if (info?.scanPages) {
          const scans = file.content.flatMap(p => p.type === "image" ? [p.image] : [])
          preview({ addedAt, name: file.name, fileId, info, scans }, source)
          continue
        }
        for (const part of file.content) {
          if (part.type === "text") preview({ addedAt, name: file.name, fileId, info, text: part.text }, source)
          if (part.type === "image") preview({ addedAt, name: file.name, fileId, image: part.image }, source)
        }
      }
      for (const [position, part] of message.content.entries()) {
        if (part.type === "image") preview({
          imageId: message.role === "assistant" ? message.id + ":" + position : undefined,
          imageThread: threads[index].remoteId,
          addedAt, name: part.filename || translate("图片"), image: part.image, generated: message.role === "assistant",
          fileId: (part as DocumentMeta).fileId,
        }, source)
      }
    }
  }
  const artifacts = await listArtifacts(account)
  for (const artifact of artifacts) {
    const thread = threads.find(t => t.remoteId === artifact.threadId)
    if (!thread) continue
    files.unshift({ artifact, name: artifact.name, generated: true, sources: [translate("对话「{name}」", { name: thread.title || translate("未命名") })] })
  }
  return { files, used: usedBytes(originals), artifacts: usedBytes(artifacts) }
}

export async function readOriginal(account: string, id: string) {
  const blob = await get<Blob>(blobKey(account, id), chatStore)
  if (!blob) throw new FileProblem("找不到原件，请重新打开资料库。")
  return blob
}

export async function identify(blob: Blob, name: string, addedAt = Date.now()): Promise<Original> {
  checkSize(blob.size)
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
  return { name, type: blob.type, size: blob.size, addedAt, sha256, blob }
}

// 解析前预检，提交时仍在写事务内重新检查，防止并发选择或多个页面超额。
export async function prepareOriginal(account: string, file: File, pending: Original[] = []) {
  const original = await identify(file, file.name)
  const saved = await listOriginals(account).catch(() => { throw new FileProblem(storageError) })
  const known = new Set(saved.map(item => item.sha256))
  let used = usedBytes(saved) + usedBytes(await listArtifacts(account))
  for (const item of [...pending, original]) {
    if (known.has(item.sha256)) continue
    checkSpace(used, item.size)
    known.add(item.sha256)
    used += item.size
  }
  return original
}

let requested = false
async function requestPersistence() {
  if (requested) return
  requested = true
  try { await navigator.storage?.persist?.() } catch { /* 拒绝持久化时继续使用普通存储。 */ }
}

class Directory {
  readonly account: string
  readonly store: IDBObjectStore
  readonly files: FileEntry[]
  readonly artifacts: ArtifactIndex[]
  artifactsChanged = false
  changed = false

  constructor(account: string, store: IDBObjectStore, files: FileEntry[], artifacts: ArtifactIndex[]) {
    this.account = account
    this.store = store
    this.files = files
    this.artifacts = artifacts
  }

  async artifact(id: string) {
    return promisifyRequest<Artifact | undefined>(this.store.get(artifactKey(this.account, id)))
  }

  saveArtifact(file: Artifact) {
    const { versions: _versions, copiedFrom: _source, review: _review, ...entry } = file
    const index = this.artifacts.findIndex(item => item.id === file.id)
    const previous = this.artifacts[index]?.size ?? 0
    checkSpace(usedBytes(this.files) + usedBytes(this.artifacts), file.size - previous)
    if (index < 0) this.artifacts.push(entry)
    else this.artifacts[index] = entry
    this.store.put(file, artifactKey(this.account, file.id))
    this.artifactsChanged = true
  }

  removeArtifacts(threadId: string) {
    for (let i = this.artifacts.length - 1; i >= 0; i--) {
      if (this.artifacts[i].threadId !== threadId) continue
      this.store.delete(artifactKey(this.account, this.artifacts[i].id))
      this.artifacts.splice(i, 1)
      this.artifactsChanged = true
    }
  }

  add(original: Original, origin: FileEntry["origin"] = "upload") {
    const existing = this.files.find(item => item.sha256 === original.sha256)
    if (existing) {
      if (origin === "generated" && existing.origin !== origin) {
        existing.origin = origin
        this.changed = true
      }
      return existing.id
    }
    checkSpace(usedBytes(this.files) + usedBytes(this.artifacts), original.size)
    if (!this.files.length) void requestPersistence()
    // 删除后重新上传同样的内容时，旧消息不能自动关联到新原件。
    const id = crypto.randomUUID()
    const { blob, ...meta } = original
    this.store.put(blob.slice(0, blob.size, blob.type), blobKey(this.account, id))
    this.files.push({ ...meta, id, threads: [], projects: [], origin })
    this.changed = true
    return id
  }

  // 生成结果属于回答，不在用户附件列表内。后续保存消息时仍要保留这条引用。
  generated(original: Original, thread: string) {
    const id = this.add(original, "generated")
    const file = this.files.find(item => item.id === id)!
    const owners = file.generatedThreads ??= []
    if (!owners.includes(thread)) owners.push(thread)
    if (!file.threads.includes(thread)) file.threads.push(thread)
    this.changed = true
    return id
  }

  remove(id: string) {
    const i = this.files.findIndex(file => file.id === id)
    if (i < 0) return
    this.files.splice(i, 1)
    this.store.delete(blobKey(this.account, id))
    this.changed = true
  }

  prune(file: FileEntry) {
    if (file.threads.length || file.projects.length || Array.from(drafts.values()).some(d => d.fileId === file.id)) return
    this.remove(file.id)
  }

  sync(kind: "threads" | "projects", owner: string, refs: { fileId?: string }[], deleting = false) {
    const ids = new Set(refs.map(item => item.fileId))
    for (const file of [...this.files]) {
      const owners = file[kind]
      if (kind === "threads" && file.generatedThreads?.includes(owner)) {
        if (!deleting) continue
        file.generatedThreads = file.generatedThreads.filter(id => id !== owner)
      }
      const was = owners.includes(owner)
      if (was === ids.has(file.id)) continue
      if (was) {
        owners.splice(owners.indexOf(owner), 1)
        this.prune(file)
      } else owners.push(owner)
      this.changed = true
    }
  }
}

// 回调只等待本事务中的 IDB 请求。文件读取、计算哈希、解析备份都在事务外完成。
export async function withFiles<T>(account: string, change: (directory: Directory) => T | Promise<T>) {
  return chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    try {
      const key = indexKey(account)
      const entries = await promisifyRequest<FileEntry[] | undefined>(store.get(key))
      const artifacts = await promisifyRequest<ArtifactIndex[] | undefined>(store.get(artifactIndexKey(account)))
      const directory = new Directory(account, store, entries ?? [], artifacts ?? [])
      const result = await change(directory)
      if (directory.artifactsChanged) {
        if (directory.artifacts.length) store.put(directory.artifacts, artifactIndexKey(account))
        else store.delete(artifactIndexKey(account))
      }
      if (directory.changed) {
        if (directory.files.length) store.put(directory.files, key)
        else store.delete(key)
      }
      await done
      return result
    } catch (error) {
      // 同步抛错（如超过站点上限）也要撤回此前已入队的写入。
      try { store.transaction.abort() } catch { /* 事务已结束。 */ }
      await done.catch(() => {})
      throw error
    }
  })
}

export function deleteOriginal(account: string, id: string) {
  return withFiles(account, directory => directory.remove(id))
}

export async function saveGeneratedImage(blob: Blob, name: string, thread: string, account = getAccountId()) {
  if (!thread || !account) throw new FileProblem("请在已保存的对话中保存生成图片。")
  if (!/^image\/(png|jpeg|webp)$/.test(blob.type) || !blob.size) throw new FileProblem("生成图片格式无效。")
  let removed = false
  const stop = onHistoryRemoval(account, thread, () => { removed = true })
  try {
    const original = await identify(blob, name)
    if (removed) throw new FileProblem("对话已删除，生成图片未保存。")
    return await withFiles(account, directory => directory.generated(original, thread))
  } catch (error) {
    throw error instanceof FileProblem ? error : new FileProblem(storageError)
  } finally {
    stop()
  }
}

export async function saveDraft(account: string, thread: string, attachmentId: string, original: Original) {
  try {
    const id = await withFiles(account, directory => directory.add(original))
    drafts.set(attachmentId, { account, thread, fileId: id })
    return id
  } catch (error) {
    throw error instanceof FileProblem ? error : new FileProblem(storageError)
  }
}

export async function removeDraft(account: string, attachmentId: string) {
  const draft = drafts.get(attachmentId)
  if (draft?.account !== account) return
  drafts.delete(attachmentId)
  await withFiles(account, directory => {
    const file = directory.files.find(item => item.id === draft.fileId)
    if (file) directory.prune(file)
  })
}

export function forgetDrafts(account: string, thread?: string) {
  const released = new Set<string>()
  for (const [id, draft] of drafts) {
    if (draft.account !== account || (thread && thread !== draft.thread)) continue
    drafts.delete(id)
    released.add(draft.fileId)
  }
  return released
}

export async function writeMessages(account: string, thread: string, value?: string) {
  const key = prefixFor(account) + "messages:" + thread
  const repo = value && JSON.parse(value) as { messages: { message: { attachments?: { id: string; fileId?: string }[] } }[] }
  const refs = repo ? repo.messages.flatMap(item => item.message.attachments ?? []) : []
  await withFiles(account, directory => {
    const stored = storeScans(directory.store, account, thread, value)
    if (value === undefined) {
      directory.store.delete(key)
      directory.removeArtifacts(thread)
      directory.store.delete(prefixFor(account) + "folder:" + thread)
      const released = forgetDrafts(account, thread)
      for (const file of [...directory.files]) {
        if (released.has(file.id)) directory.prune(file)
      }
    } else directory.store.put(stored, key)
    directory.sync("threads", thread, refs, value === undefined)
  })
  for (const ref of refs) {
    if (drafts.get(ref.id)?.account === account) drafts.delete(ref.id)
  }
}
