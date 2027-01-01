import { imageMeta, savedImage, rasterImage } from "@/lib/image-data"
import { svgData } from "@/lib/svg"
import { pageChanges, parsePages, readPages } from "@/features/pages/store"
import { memoryLimit, parseMemories, readMemories, validMemory, validText, type Memory } from "@/lib/memories"
import { exportedArtifacts, importArtifacts } from "@/features/artifacts/backup"
import { getSession } from "@/lib/api/session"
import { readTask } from "./task-record"
import { redactCredentials, redactName } from "@/runtime/tasks/redact"
import { fileKind } from "@/features/artifacts/types"
import { promisifyRequest } from "idb-keyval"
import { createChatStorage, memoryChanges, prefixFor, readMessages, requestPersistence } from "@/lib/storage"
import { projectKey, readProjects, refreshProjects, type Project } from "@/lib/projects"
import { checkSize, FileProblem, identify, listOriginals, readOriginal, storageError, withFiles, type Original } from "@/lib/files"
import { fileOptions, originalIssue } from "./file-options"
import type { DocumentInfo } from "@/features/attachments/limits"
import { loadScans, storeScans } from "@/features/attachments/scans"
import { parseUrl } from "@/lib/compat"

const format = "new-api-chat/1"

class BackupFormatError extends Error {}

function check(condition: unknown): asserts condition {
  if (!condition) throw new BackupFormatError("对话备份格式不正确。")
}
function record(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value))
}

function parts(value: unknown, role: string) {
  check(Array.isArray(value))
  return value.map((part: unknown) => {
    record(part)
    if (part.type === "source" && role === "assistant") {
      check(typeof part.url === "string" && /^https?:\/\//i.test(part.url))
      const url = parseUrl(part.url)
      check(url && !url.username && !url.password)
      return { type: part.type, sourceType: "url", url: url.href, id: url.href,
        title: typeof part.title === "string" ? part.title : url.host }
    }
    // 已停止时残留的进度标记按旧备份结构导出。
    if (part.type === "data" && role === "assistant" && (part.name === "drawing" || part.name === "searching" || part.name === "compacting")) {
      check(typeof part.data === "string")
      return { type: part.type, name: "activity", data: part.name === "drawing" ? "正在生成图像" :
        part.name === "compacting" ? "已停止压缩，对话没有改变。" : "正在搜索：" + part.data }
    }
    if (part.type === "data" && part.name === "activity" && role === "assistant") {
      check(typeof part.data === "string")
      return { type: part.type, name: "activity", data: part.data }
    }
    if (part.type === "image") {
      check(typeof part.image === "string" && (role === "assistant" ? savedImage : rasterImage).test(part.image))
      const key = getSession()?.apiKey
      let image = part.image
      if (image.startsWith("data:image/svg+xml;")) {
        try { image = svgData(image.split(",")[1], key) } catch { throw new BackupFormatError("对话备份格式不正确。") }
      }
      const provider = part.providerMetadata
      const meta = role === "assistant" && provider && typeof provider === "object" && "newchat" in provider
        ? imageMeta(provider.newchat, key) : undefined
      return { type: part.type, image, filename: typeof part.filename === "string" ? part.filename : undefined,
        ...meta && { providerMetadata: { newchat: meta } } }
    }
    check((part.type === "text" || part.type === "reasoning" && role === "assistant") && typeof part.text === "string")
    if (part.type === "reasoning" && part.timing !== undefined) {
      const { timing } = part
      record(timing)
      const { startedAt, completedAt } = timing
      check([startedAt, completedAt ?? 0].every(Number.isFinite))
      return { type: part.type, text: part.text, timing: { startedAt, completedAt } }
    }
    return { type: part.type, text: part.text }
  })
}

function messageContent(value: unknown, role: string) {
  if (role !== "assistant" || !Array.isArray(value)) return parts(value, role)
  const tasks = value.filter(p => p?.type === "data" && p.name === "task")
  if (!tasks.length) return parts(value, role)
  check(tasks.length === 1)
  const safe = readTask(tasks[0].data)
  const visible = value.filter(p => p?.type !== "tool-call" && p !== tasks[0] && p?.type !== "reasoning")
  return [...safe, ...parts(visible, role)]
}

function documentInfo(value: unknown): DocumentInfo | undefined {
  if (value === undefined) return
  record(value)
  const { characters, pages, scanned, scanPages, readPages, percent, reason } = value
  check(typeof characters === "number" && Number.isSafeInteger(characters) && characters >= 0)
  check(pages === undefined || typeof pages === "number" && Number.isSafeInteger(pages) && pages > 0)
  check(scanPages === undefined || typeof scanPages === "number" && Number.isSafeInteger(scanPages) &&
    scanPages > 0 && pages && scanPages <= pages && characters === 0)
  check(scanned === undefined || typeof scanned === "boolean")
  check(readPages === undefined || typeof readPages === "number" && Number.isSafeInteger(readPages)
    && pages && readPages >= 1 && readPages <= pages)
  check(percent === undefined || typeof percent === "number" && percent >= 0 && percent <= 100)
  check(reason === undefined || typeof reason === "string" && reason.length < 120)
  return { characters, pages, scanned, scanPages, readPages, percent, reason }
}

function attachment(value: unknown) {
  record(value)
  const { name, type, contentType, id } = value
  check(typeof name === "string" && typeof id === "string" && (type === "image" || type === "document"))
  const content = parts(value.content, "user")
  const info = documentInfo(value.info)
  if (info?.scanPages) {
    check(type === "document" && content.length === info.scanPages && content.every(p => p.type === "image"))
  } else check(content.length === 1 && content[0].type === (type === "image" ? "image" : "text"))
  return { name, type, id, info, fileId: reference(value), contentType: typeof contentType === "string" ? contentType : "",
    content, status: { type: "complete" } }
}

function reference(value: Record<string, unknown>) {
  check(value.fileId === undefined || typeof value.fileId === "string" && value.fileId.length > 0)
  return value.fileId
}

function pin(value: unknown) {
  check(value === undefined || typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  return value
}

// 中断的原因随同步保留，让另一台设备也能看出回答没有写完。
function ending(value: unknown) {
  if (value === undefined) return
  record(value)
  const { type, reason } = value
  if (type === "complete") return { type }
  check(type === "incomplete" && typeof reason === "string")
  const error = value.error as { code?: unknown; message?: unknown; statusCode?: unknown } | undefined
  return { type, reason, error: typeof error?.code === "string" && typeof error.message === "string"
    ? { code: error.code, message: error.message, statusCode: typeof error.statusCode === "number" ? error.statusCode : undefined } : undefined }
}

// 只重建本站支持的消息和附件，保留父子关系与当前分支。外部备份不能指定存储键或写入系统提示词。
// 同步与备份使用同一套检查，只多保留回答的结束状态。
export function conversation(value: unknown, sync = false) {
  record(value)
  const { title, status, headId } = value
  check(typeof title === "string" && (status === "regular" || status === "archived"))
  check(Array.isArray(value.messages))
  const ids = new Set<string>()
  const messages = value.messages.map((item: unknown) => {
    record(item)
    const { parentId, message } = item
    record(message)
    const { id, role, createdAt, attachments } = message
    check(parentId === null || typeof parentId === "string" && ids.has(parentId))
    check(typeof id === "string" && !!id && !ids.has(id))
    ids.add(id)
    check(role === "user" || role === "assistant")
    check(typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt)))
    check(attachments === undefined || Array.isArray(attachments))
    const metadata: { custom: { quote?: { text: string; messageId: string }; partialRevision?: true; reviewDiff?: true; runOutput?: true } } = { custom: {} }
    if (role === "user" && message.metadata !== undefined) {
      record(message.metadata)
      const { custom } = message.metadata
      if (custom !== undefined) record(custom)
      if (custom?.partialRevision === true) metadata.custom.partialRevision = true
      if (custom?.reviewDiff === true) metadata.custom.reviewDiff = true
      if (custom?.runOutput === true) metadata.custom.runOutput = true
      if (custom?.quote !== undefined) {
        record(custom.quote)
        const { text, messageId } = custom.quote
        check(typeof text === "string" && !!text.trim() && typeof messageId === "string" && !!messageId)
        metadata.custom.quote = { text, messageId }
      }
    }
    return { parentId, message: {
      id, role, createdAt, content: messageContent(message.content, role), metadata,
      attachments: role === "user" ? attachments?.map(attachment) ?? [] : undefined,
      ...sync && role === "assistant" && { status: ending(message.status) },
    } }
  })
  check(headId == null || typeof headId === "string" && ids.has(headId))
  const projectIndex = value.projectIndex
  check(projectIndex === undefined || typeof projectIndex === "number" && Number.isSafeInteger(projectIndex))
  const custom = value.custom
  if (custom !== undefined) record(custom)
  const mode = custom?.mode
  check(mode === undefined || mode === "work" || mode === "code")
  const image = mode !== "code" && custom?.image === true ? true : undefined
  const pinned = pin(custom?.pinned)
  const locked = custom?.locked
  check(locked === undefined || typeof locked === "boolean")
  return { title, status, headId, messages, projectIndex, artifacts: value.artifacts,
    custom: mode || pinned || locked || image ? { mode, pinned, locked, image } : undefined }
}

export function projectFields(value: unknown) {
  record(value)
  const { name, instructions } = value
  check(typeof name === "string" && name.trim() && typeof instructions === "string" && Array.isArray(value.files))
  const files = value.files.map((entry: unknown) => {
    record(entry)
    check(typeof entry.name === "string" && typeof entry.text === "string")
    return { name: entry.name, text: entry.text, fileId: reference(entry), info: documentInfo(entry.info) }
  })
  return { name, instructions, files, pinned: pin(value.pinned) }
}

// 只有带已知扩展名的文件才保留扩展名，其他名称仍整段隐藏。
export function codeName(name: string) {
  try { return !!fileKind(name) } catch { return false }
}

function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function exportConversations(accountId: string, include = fileOptions(accountId)?.include ?? false) {
  fileOptions(accountId)?.report("")
  const session = getSession()
  const apiKey = session?.accountId === accountId ? session.apiKey : undefined
  const projects = await readProjects(accountId)
  const { threads } = await createChatStorage(accountId).list()
  const repositories = await readMessages(accountId, threads.map(thread => thread.remoteId))
  // 和项目、生成图片一样，来源只记录备份内的顺序。-1 表示原对话已删除。
  const memories = (await readMemories(accountId)).map(item => ({
    ...item, source: String(threads.findIndex(t => t.remoteId === item.source)),
  }))
  const pages = await readPages(accountId)
  for (const page of pages) for (const block of page.blocks) {
    if (!block.source) continue
    const index = threads.findIndex(t => t.remoteId === block.source!.threadId)
    if (index < 0) delete block.source
    else block.source.threadId = String(index)
  }
  const files = await exportedArtifacts(accountId)
  const conversations = await Promise.all(threads.map(async ({ title, status, custom, remoteId }, index) => {
    const data = JSON.parse(await loadScans(accountId, remoteId, repositories[index] ?? '{"messages":[]}'))
    const project = projects.findIndex(p => p.id === custom?.projectId)
    const names = new Set<string>()
    const attached = files.filter(f => f?.threadId === remoteId).map(file => {
      const { id, messageId, versions, copiedFrom, group, review } = file!
      // 不同的文件名隐藏后可能相同，导入会拒绝重名，因此加上序号。
      const safe = redactName(file!.name, apiKey)
      let name = safe
      for (let n = 2; names.has(JSON.stringify([group, name.toLowerCase()])); n++) name = safe.replace(/(?=\.[^.]*$)/, "-" + n)
      names.add(JSON.stringify([group, name.toLowerCase()]))
      return { id, name, messageId, versions, copiedFrom, group, review }
    })
    return conversation({ custom, artifacts: attached.length ? attached : undefined, title: title ?? "", status, headId: data.headId, messages: data.messages,
      projectIndex: project < 0 ? undefined : project })
  }))
  const originals = []
  const ids = new Set<string>()
  if (include) {
    const referenced = new Set([
      ...projects.flatMap(p => p.files.map(f => f.fileId)),
      ...conversations.flatMap(c => c.messages.flatMap(m => m.message.attachments?.map(f => f.fileId) ?? [])),
    ])
    for (const file of await listOriginals(accountId)) {
      const generatedIn = file.generatedThreads?.map(id => threads.findIndex(t => t.remoteId === id)).filter(i => i >= 0)
      if (!referenced.has(file.id) && !generatedIn?.length) continue
      const { id, name, type, sha256, addedAt } = file
      const original = await readOriginal(accountId, id)
      // Base64 会绕过字符串脱敏。原件按摘要校验，不能改写字节后导出。
      const issue = await originalIssue(name, original, apiKey)
      if (issue) throw new FileProblem(issue)
      const data = await encode(original)
      originals.push({ id, name, type, sha256, addedAt, data, generatedIn, origin: file.origin ?? "upload" })
      ids.add(id)
    }
  }
  // 已手动删除的原件不留下悬空引用。
  return JSON.stringify({ format, conversations, pages: pages.length ? pages : undefined, memories: memories.length ? memories : undefined, projects: projects.map(projectFields),
    originals: include ? originals : undefined }, (key, value) => {
    if (key === "fileId" && !ids.has(value)) return undefined
    if ((key === "account" || key === "keyId") && value === "") return undefined
    if (typeof value !== "string") return value
    return key === "name" && codeName(value) ? redactName(value, apiKey) : redactCredentials(value, apiKey)
  })
}

export async function importConversations(accountId: string, text: string) {
  fileOptions(accountId)?.report("")
  try {
    return await restore(accountId, text)
  } catch (error) {
    if (error instanceof FileProblem) fileOptions(accountId)?.report(error.alert)
    throw error
  }
}

async function decodeOriginals(value: unknown = []) {
  check(Array.isArray(value))
  const files = new Map<string, { file: Original; origin?: "upload" | "generated"; generatedIn?: number[] }>()
  for (const entry of value as unknown[]) {
    record(entry)
    const { id, name, type, sha256, addedAt, data } = entry
    check(typeof id === "string" && !!id && !files.has(id) && typeof name === "string" && typeof type === "string")
    check(typeof addedAt === "number" && Number.isFinite(new Date(addedAt).getTime()) && typeof data === "string")
    checkSize(Math.floor(data.length / 4 * 3) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0))
    const raw = atob(data)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    let file = await identify(new Blob([bytes], { type }), name, addedAt)
    check(file.sha256 === sha256)
    if (type === "image/svg+xml" && (entry.origin === "generated" || entry.generatedIn !== undefined)) {
      const safe = svgData(data, getSession()?.apiKey).split(",")[1]
      if (safe !== data) file = await identify(new Blob([Uint8Array.from(atob(safe), ch => ch.charCodeAt(0))], { type }), name, addedAt)
    }
    const { generatedIn, origin } = entry
    check(origin === undefined || origin === "upload" || origin === "generated")
    check(generatedIn === undefined || Array.isArray(generatedIn) && /^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(type)
      && generatedIn.every(i => Number.isSafeInteger(i) && i >= 0))
    files.set(id, { file, origin, generatedIn })
  }
  return files
}

async function restore(accountId: string, text: string) {
  const data: unknown = JSON.parse(text)
  record(data)
  check(data.format === format && Array.isArray(data.conversations))
  check(data.projects === undefined || Array.isArray(data.projects))
  const projects: Project[] = (data.projects ?? []).map((value: unknown) => ({
    ...projectFields(value), id: crypto.randomUUID(), review: true,
  }))
  check(data.memories === undefined || Array.isArray(data.memories))
  if (data.memories && data.memories.length > 100) throw new BackupFormatError(memoryLimit)
  const pages = parsePages(data.pages)
  check(data.conversations.length || projects.length || data.memories?.length || pages.length)
  const prefix = prefixFor(accountId)
  const entries = data.conversations.map(entry => conversation(entry)).map(({ title, status, messages, headId, projectIndex, artifacts, custom }) => {
    const date = messages.at(-1)?.message.createdAt
    check(projectIndex === undefined || projects[projectIndex])
    const projectId = projectIndex === undefined ? undefined : projects[projectIndex].id
    const remoteId = crypto.randomUUID()
    return {
      artifacts: importArtifacts(artifacts, remoteId, messages),
      thread: { remoteId, title, status, custom: { ...custom, projectId, lastMessageAt: date ? Date.parse(date) : Date.now() } },
      messages, headId,
    }
  })
  const memories: Memory[] = (data.memories ?? []).map((item: unknown) => {
    check(validMemory(item))
    check(/^(?:-1|0|[1-9]\d*)$/.test(item.source))
    const thread = entries[Number(item.source)]?.thread
    check(thread || item.source === "-1")
    const text = redactCredentials(item.text, getSession()?.apiKey)
    check(validText(text))
    return { id: crypto.randomUUID(), source: thread?.remoteId ?? crypto.randomUUID(), text, created: item.created, review: true }
  })
  for (const page of pages) {
    page.id = crypto.randomUUID()
    for (const block of page.blocks) {
      const { source } = block
      if (!source) continue
      check(/^(?:0|[1-9]\d*)$/.test(source.threadId))
      const entry = entries[Number(source.threadId)]
      check(entry && entry.messages.some(m => m.message.id === source.messageId && m.message.role === "assistant"))
      source.threadId = entry.thread.remoteId
    }
  }
  const originals = await decodeOriginals(data.originals)
  // 编号和归属都由本机重建，不能用外部编号去关联已有文件。
  await withFiles(accountId, async directory => {
    const { store } = directory
    const mapping = new Map<string, string>()
    for (const [id, { file, generatedIn }] of originals) {
      for (const index of generatedIn ?? []) {
        check(entries[index])
        mapping.set(id, directory.generated(file, entries[index].thread.remoteId))
      }
    }
    function restoreRef(ref: { fileId?: string; fileSize?: number }) {
      if (!ref.fileId) return
      const original = originals.get(ref.fileId)
      check(original)
      const local = mapping.get(ref.fileId) ?? directory.add(original.file, original.origin)
      mapping.set(ref.fileId, local)
      ref.fileId = local
      ref.fileSize = original.file.size
    }
    const key = prefix + "threads"
    const raw = await promisifyRequest<string | undefined>(store.get(key))
    const existing: unknown = JSON.parse(raw ?? "[]")
    check(Array.isArray(existing))
    if (pages.length) {
      const key = prefix + "pages"
      const saved = parsePages(await promisifyRequest(store.get(key)))
      store.put([...pages, ...saved], key)
    }
    if (memories.length) {
      const key = prefix + "memories"
      const saved = parseMemories(await promisifyRequest(store.get(key)), getSession()?.apiKey)
      if (saved.length + memories.length > 100) throw new BackupFormatError(memoryLimit)
      store.put([...saved, ...memories], key)
    }
    if (projects.length) {
      for (const project of projects) {
        project.files.forEach(restoreRef)
        directory.sync("projects", project.id, project.files)
      }
      const key = projectKey(accountId)
      const saved = await promisifyRequest<Project[] | undefined>(store.get(key))
      store.put([...projects, ...(saved ?? [])], key)
    }
    for (const { thread, messages, headId, artifacts } of entries) {
      for (const file of artifacts) directory.saveArtifact(file)
      const refs = messages.flatMap(item => item.message.attachments ?? [])
      refs.forEach(restoreRef)
      directory.sync("threads", thread.remoteId, refs)
      store.add(storeScans(store, accountId, thread.remoteId, JSON.stringify({ messages, headId })),
        prefix + "messages:" + thread.remoteId)
    }
    check(mapping.size === originals.size)
    store.put(JSON.stringify([...entries.map(entry => entry.thread), ...existing]), key)
  }).catch(error => {
    if (error instanceof FileProblem || error instanceof BackupFormatError) throw error
    throw new FileProblem(storageError)
  })
  void requestPersistence()
  if (pages.length) pageChanges.dispatchEvent(new Event(accountId))
  if (memories.length) memoryChanges.dispatchEvent(new Event(accountId))
  refreshProjects(accountId)
  return entries.length
}
