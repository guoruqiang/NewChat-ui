import { promisifyRequest } from "idb-keyval"
import { importArtifacts } from "@/features/artifacts/backup"
import type { Artifact } from "@/features/artifacts/types"
import { loadScans, storeScans } from "@/features/attachments/scans"
import { conversation } from "@/features/export/backup"
import { pageChanges } from "@/features/pages/store"
import { FileProblem, listOriginals, storageError, withFiles, type FileEntry, type Original } from "@/lib/files"
import { refreshProjects } from "@/lib/projects"
import { createChatStorage, memoryChanges, messageChanges, prefixFor } from "@/lib/storage"
import { digest, utf8, type Keys } from "./crypto"
import { stable, type OriginalRef, type PlainValue, type ThreadValue } from "./merge"
import { fieldNames, idOf, lists, metaText, packThread, plainFields, readThread, signThread, unpack, type Fetch, type LocalThread, type Message, type Meta, type Plain, type Repo } from "./records"

/** 写回本机后的摘要。undefined 表示本机内容刚刚变过，这次不写，下次同步再合并。 */
export type Written = { m: string; d?: string } | undefined
const memoryCount = 100

// 本机没有的原始文件先取回来。同样内容的文件只存一份。
async function collect(account: string, files: OriginalRef[] = [], read: Fetch) {
  const known = new Set((await listOriginals(account)).map(file => file.sha256))
  return Promise.all(files.map(async ref => {
    const { name, type, size, addedAt, sha256, data } = ref
    if (known.has(sha256)) return { ref }
    const bytes = await read(data.$file)
    const actual = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("")
    if (actual !== sha256) throw new Error("original")
    return { ref, original: { name, type, size, addedAt, sha256, blob: new Blob([bytes], { type }) } satisfies Original }
  }))
}

// 收到的记录用原件的摘要表示附件，写入本机时换成本机编号。
function relink(files: { fileId?: string; fileSize?: number }[], originals: FileEntry[]) {
  for (const file of files) {
    const entry = file.fileId && originals.find(item => item.sha256 === file.fileId)
    if (entry) Object.assign(file, { fileId: entry.id, fileSize: entry.size })
    else delete file.fileId
  }
}

const refuse = (error: unknown): never => {
  throw error instanceof FileProblem ? error : new FileProblem(storageError)
}

const unchanged = (now: LocalThread | undefined, text: string | undefined, meta: Meta | undefined) =>
  now?.raw === text && (!now || !meta || metaText(now.meta) === metaText(meta))

export async function writeThread(account: string, keys: Keys, key: string, root: string, attach: boolean, fetch: Fetch): Promise<Written> {
  const id = idOf(key)
  const before = await readThread(account, id)
  const packed = before && await packThread(account, keys, before, attach)
  // 本机已有的图片和长文字直接用，不重复下载。
  const read: Fetch = async name => {
    const local = await packed?.blobs.get(name)?.()
    return local === undefined ? fetch(name) : typeof local === "string" ? utf8(local) : local
  }
  const target: ThreadValue = JSON.parse(root)
  const value = await unpack({ messages: target.messages, artifacts: target.artifacts }, read)
  const fields = Object.fromEntries(Object.entries(target.fields).map(([name, [item]]) => [name, item ?? undefined]))
  const checked = conversation({ title: fields.title, status: fields.status, custom: fields, headId: target.headId, messages: value.messages }, true)
  const artifacts = importArtifacts(value.artifacts, id, checked.messages, true)
  const originals = await collect(account, attach ? target.files : undefined, read)

  // 没有变化的消息保留本机原样，其中有些信息不参与同步。本机刚写入或还在生成的消息接在后面。
  const local: Repo = before ? JSON.parse(await loadScans(account, id, before.raw)) : { messages: [] }
  const mine = new Map(local.messages.map(item => [item.message.id, item]))
  const same = new Map((packed && JSON.parse(packed.root) as ThreadValue)?.messages.map(item => [item.message.id, stable(item)]))
  const fresh: Message[] = []
  const messages = (checked.messages as unknown as Repo["messages"]).map((item, index) => {
    const kept = mine.get(item.message.id)
    if (kept && same.get(item.message.id) === stable(target.messages[index])) return kept
    fresh.push(item.message)
    return item
  })
  const ids = new Set(messages.map(item => item.message.id))
  const extra = local.messages.filter(item => !ids.has(item.message.id))
  const headId = extra.some(item => item.message.id === local.headId) ? local.headId : target.headId
  const all = [...messages, ...extra]

  const saved = await withFiles(account, async directory => {
    const { store } = directory
    const [messagesKey, threadsKey] = ["messages:" + id, "threads"].map(name => prefixFor(account) + name)
    const text = await promisifyRequest<string | undefined>(store.get(messagesKey))
    const metas: Meta[] = JSON.parse(await promisifyRequest<string | undefined>(store.get(threadsKey)) ?? "[]")
    const old = metas.find(meta => meta.remoteId === id)
    if (!unchanged(before, text, old)) return
    const current = async () => Promise.all(directory.artifacts.filter(file => file.threadId === id)
      .map(async file => await directory.artifact(file.id) as Artifact))
    const byId = new Map(before?.files.map(file => [file.id, stable(file)]))
    if ((await current()).some(file => byId.get(file.id) !== stable(file))) return

    for (const { ref, original } of originals) {
      const entry = directory.files.find(file => file.sha256 === ref.sha256)
      if (ref.generated) {
        if (original) directory.generated(original, id)
        else if (entry && !entry.generatedThreads?.includes(id)) directory.generated({ ...entry, blob: new Blob() }, id)
      } else if (original) directory.add(original, ref.origin === "generated" ? "generated" : "upload")
    }
    for (const message of fresh) relink(message.attachments ?? [], directory.files)
    for (const file of artifacts) if (byId.get(file.id) !== stable(file)) directory.saveArtifact(file)
    const next = storeScans(store, account, id, JSON.stringify({ messages: all, headId }))!
    store.put(next, messagesKey)
    directory.sync("threads", id, all.flatMap(item => item.message.attachments ?? []))

    const custom: Record<string, unknown> = { ...old?.custom }
    for (const name of fieldNames) {
      if (fields[name] === undefined) delete custom[name]
      else custom[name] = fields[name]
    }
    const last = Math.max(0, ...all.map(item => Date.parse(item.message.createdAt) || 0), Number(custom.lastMessageAt) || 0)
    if (last) custom.lastMessageAt = last
    const meta: Meta = { ...old, remoteId: id, title: String(fields.title ?? ""), status: fields.status as Meta["status"], custom }
    store.put(JSON.stringify(old ? metas.map(item => item === old ? meta : item) : [meta, ...metas]), threadsKey)
    return { text: next, meta, files: await current() }
  }).catch(refuse)
  if (!saved) return
  messageChanges.dispatchEvent(new CustomEvent(account, { detail: id }))
  return { m: await signThread(saved.meta, saved.files), d: await digest(saved.text) }
}

/** 删除会话沿用现有的做法，附件、成果和待取的回答一起清理。 */
export async function removeThread(account: string, key: string, seen: string | undefined) {
  const now = await readThread(account, idOf(key))
  if (now && await digest(now.raw) !== seen) return false
  await createChatStorage(account).delete(idOf(key))
  return true
}

const notify = (account: string, kind: Plain) => {
  if (kind === "p") refreshProjects(account)
  else (kind === "g" ? pageChanges : memoryChanges).dispatchEvent(new Event(account))
}

/** 项目、页面和记忆。root 为空表示删除。before 是扫描时的原文，不一致说明刚刚改过。 */
export async function writePlain(account: string, key: string, root: string | undefined, before: string | undefined, attach: boolean, read: Fetch): Promise<Written> {
  const kind = key[0] as Plain
  const id = idOf(key)
  const target: PlainValue | undefined = root === undefined ? undefined : JSON.parse(root)
  const value = target && await unpack(target.data, read)
  const item = value && { ...plainFields(kind, { ...value, id }), id }
  const originals = await collect(account, attach ? target?.files : undefined, read)
  const listKey = prefixFor(account) + lists[kind]
  const text = await withFiles(account, async directory => {
    const list = await promisifyRequest<{ id: string }[] | undefined>(directory.store.get(listKey)) ?? []
    const old = list.find(entry => entry.id === id)
    if ((old && JSON.stringify(old)) !== before) return
    for (const { original } of originals) if (original) directory.add(original)
    if (kind === "p") {
      const files = (item as { files?: { fileId?: string }[] } | undefined)?.files ?? []
      relink(files, directory.files)
      // 没有同步原始文件时，同名同内容的资料继续连着本机的原件。
      const mine = (old as { files?: { name: string; text: string; fileId?: string; fileSize?: number }[] } | undefined)?.files ?? []
      for (const file of files as typeof mine) {
        const kept = !attach && mine.find(entry => entry.name === file.name && entry.text === file.text)
        if (kept && kept.fileId) Object.assign(file, { fileId: kept.fileId, fileSize: kept.fileSize })
      }
      directory.sync("projects", id, files, !item)
    }
    let next = !item ? list.filter(entry => entry !== old) : old ? list.map(entry => entry === old ? item : entry) : [item, ...list]
    // 本机最多保存 100 条记忆，超出时留下较新的。
    if (kind === "m" && next.length > memoryCount) {
      next = (next as { id: string; created: number }[]).sort((a, b) => b.created - a.created).slice(0, memoryCount)
    }
    directory.store.put(next, listKey)
    return item ? JSON.stringify(item) : ""
  }).catch(refuse)
  if (text === undefined) return
  notify(account, kind)
  return { m: await digest(text) }
}
