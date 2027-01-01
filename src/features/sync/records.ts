import { get, getMany, promisifyRequest } from "idb-keyval"
import type { Artifact } from "@/features/artifacts/types"
import { loadScans } from "@/features/attachments/scans"
import { codeName, conversation, projectFields } from "@/features/export/backup"
import { parsePages } from "@/features/pages/store"
import { getSession } from "@/lib/api/session"
import { artifactKey, listArtifacts, listOriginals, readOriginal, type FileEntry } from "@/lib/files"
import { rasterImage, savedImage } from "@/lib/image-data"
import { validMemory } from "@/lib/memories"
import { isDraft } from "@/lib/merge-history"
import { chatStore, prefixFor } from "@/lib/storage"
import { redactCredentials, redactName } from "@/runtime/tasks/redact"
import { digest, nameOf, type Bytes, type Keys } from "./crypto"
import { inOrder, stable, type Fields, type Item, type OriginalRef, type ThreadValue } from "./merge"

/** 记录编号的第一个字母表示种类：对话、项目、页面、记忆。 */
export type Kind = "t" | "p" | "g" | "m"
export const kindOf = (key: string) => key[0] as Kind
export const idOf = (key: string) => key.slice(2)
export const lists = { p: "projects", g: "pages", m: "memories" }
export type Plain = keyof typeof lists

/** root 是记录的正文。blobs 是其中较长的文字和图片，按内容编号单独存，同样的内容只传一次。 */
export type Packed = { root: string; blobs: Map<string, () => Promise<string | Bytes>> }
export type Fetch = (id: string) => Promise<Bytes>
/** 上次同步后记下的修改时间，用来判断这次改了哪些字段。 */
export type Times = { f?: Fields; at?: number }
export type Found = {
  /** 标题、成果等小内容的摘要，用来判断有没有变。 */
  signature: string
  /** 项目、页面和记忆在本机的原文，写回前用来确认没有变过。 */
  text?: string
  /** 只有对话有正文，可能很大，需要时才读。 */
  raw?: () => Promise<string | undefined>
  pack: (keys: Keys, times: Times, raw?: string) => Promise<Packed>
}

const large = 32 * 1024
export type Meta = { remoteId: string; status: "regular" | "archived"; title?: string; custom?: Record<string, unknown> }
export type Message = Item["message"] & { metadata?: { custom?: Record<string, unknown> }; attachments?: { fileId?: string; fileSize?: number }[] }
export type Repo = { headId?: string | null; messages: { parentId: string | null; message: Message }[] }

// 与备份相同的隐藏规则。图片已经检查过格式，不会带有密钥。
async function pack(keys: Keys, value: object): Promise<Packed> {
  const key = getSession()?.apiKey
  const blobs: Packed["blobs"] = new Map()
  const waiting: Promise<void>[] = []
  function walk(item: unknown, name?: string): unknown {
    if (typeof item === "string") {
      const safe = savedImage.test(item) || rasterImage.test(item) ? item
        : name === "name" && codeName(item) ? redactName(item, key) : redactCredentials(item, key)
      if (safe.length < large) return safe
      const ref = { $blob: "" }
      waiting.push(nameOf(keys, safe).then(id => {
        ref.$blob = id
        blobs.set(id, async () => safe)
      }))
      return ref
    }
    if (Array.isArray(item)) return item.map(entry => walk(entry))
    if (!item || typeof item !== "object") return item
    return Object.fromEntries(Object.entries(item).map(([field, entry]) => [field, walk(entry, field)]))
  }
  const safe = walk(value)
  await Promise.all(waiting)
  return { root: stable(safe), blobs }
}

export async function unpack<T>(value: T, read: Fetch): Promise<T> {
  async function walk(item: unknown): Promise<unknown> {
    if (Array.isArray(item)) return Promise.all(item.map(walk))
    if (!item || typeof item !== "object") return item
    if ("$blob" in item) return new TextDecoder().decode(await read(String(item.$blob)))
    return Object.fromEntries(await Promise.all(Object.entries(item).map(async ([field, entry]) => [field, await walk(entry)])))
  }
  return await walk(value) as T
}

/** 正文里引用的其他文件。 */
export function refsIn(root: string) {
  return [...new Set([...root.matchAll(/\{"\$(?:blob|file)":"([0-9a-f]{32})"\}/g)].map(match => match[1]))]
}

// 原始文件按原件的摘要编号，不用每次都读出来。上传时才读取内容。
async function withOriginals(keys: Keys, account: string, files: FileEntry[], packed: (list?: OriginalRef[]) => Promise<Packed>, generatedIn?: string) {
  const list = await Promise.all(files.map(async file => ({
    sha256: file.sha256, name: file.name, type: file.type, size: file.size, addedAt: file.addedAt, origin: file.origin,
    generated: generatedIn && file.generatedThreads?.includes(generatedIn) ? true as const : undefined,
    data: { $file: await nameOf(keys, "file:" + file.sha256) },
  })))
  list.sort((a, b) => a.sha256 < b.sha256 ? -1 : 1)
  const out = await packed(list.length ? list : undefined)
  for (const { data, sha256 } of list) {
    const entry = files.find(file => file.sha256 === sha256)!
    out.blobs.set(data.$file, async () => new Uint8Array(await (await readOriginal(account, entry.id)).arrayBuffer()))
  }
  return out
}

export const fieldNames = ["mode", "pinned", "locked", "image", "projectId"]
function fieldsOf({ title, status, custom = {} }: Meta, previous: Fields = {}): Fields {
  const now: Record<string, unknown> = { title: title ?? "", status }
  for (const name of fieldNames) now[name] = custom[name] ?? null
  return Object.fromEntries(Object.entries(now).map(([name, value]) => {
    const old = previous[name]
    if (old && stable(old[0]) === stable(value)) return [name, old]
    return [name, [value, old ? Math.max(Date.now(), old[1] + 1) : 0]]
  }))
}

/** 标题、置顶等小字段的文字，用来比较有没有变。 */
export const metaText = ({ title, status, custom = {} }: Meta) => stable([title ?? "", status, fieldNames.map(name => custom[name] ?? null)])
export async function signThread(meta: Meta, files: Artifact[]) {
  return metaText(meta) + (files.length ? await digest(stable([...files].sort((a, b) => a.id < b.id ? -1 : 1))) : "")
}

// 还在生成或等待确认的回答先不同步，写完后再带上。已经接着往下问的按已停止处理。
function settled(repo: Repo): Repo {
  const parents = new Set(repo.messages.map(item => item.parentId))
  const messages = repo.messages.flatMap(item => {
    const { message } = item
    const open = isDraft(message) || message.status?.type === "running" || message.status?.type === "requires-action"
    if (!open) return [item]
    return parents.has(message.id) ? [{ ...item, message: { ...message, status: { type: "incomplete", reason: "cancelled" } } }] : []
  })
  const ids = new Set(messages.map(item => item.message.id))
  const head = repo.messages.find(item => item.message.id === repo.headId)
  return { messages, headId: !repo.headId || ids.has(repo.headId) ? repo.headId : head?.parentId }
}

async function threadValue(account: string, meta: Meta, raw: string, files: Artifact[], originals: FileEntry[], fields: Fields, attach: boolean) {
  const repo = settled(JSON.parse(await loadScans(account, meta.remoteId, raw)))
  const { messages, headId } = conversation({ title: meta.title ?? "", status: meta.status, headId: repo.headId, messages: repo.messages }, true)
  const byId = new Map(originals.map(file => [file.id, file.sha256]))
  for (const { message } of messages) {
    for (const file of message.attachments ?? []) file.fileId = attach ? byId.get(file.fileId ?? "") : undefined
    // 任务编号只在本机使用，每次读取都会换。
    for (const part of message.content) if (part.type === "data" && part.name === "task") (part.data as { id: string }).id = message.id
  }
  return { fields, headId: headId ?? null, messages: inOrder(messages as unknown as Item[]),
    artifacts: files.length ? files.map(({ id, name, messageId, versions, copiedFrom, group, review }) =>
      ({ id, name, messageId, versions, copiedFrom, group, review })).sort((a, b) => a.id < b.id ? -1 : 1) : undefined,
  } satisfies Omit<ThreadValue, "artifacts"> & { artifacts?: unknown }
}

/** 一个对话在本机的全部内容。 */
export type LocalThread = { meta: Meta; files: Artifact[]; raw: string }
export async function readThread(account: string, id: string): Promise<LocalThread | undefined> {
  const prefix = prefixFor(account)
  const [metas, raw] = await getMany<string | undefined>([prefix + "threads", prefix + "messages:" + id], chatStore)
  const meta = (JSON.parse(metas ?? "[]") as Meta[]).find(item => item.remoteId === id)
  if (!raw) return
  const index = (await listArtifacts(account)).filter(file => file.threadId === id)
  const files = (await getMany<Artifact | undefined>(index.map(file => artifactKey(account, file.id)), chatStore)).filter(file => !!file)
  return { meta: meta ?? { remoteId: id, status: "regular" }, files, raw }
}

export async function packThread(account: string, keys: Keys, { meta, files, raw }: LocalThread, attach: boolean, times: Times = {}) {
  const id = meta.remoteId
  const originals = attach ? await listOriginals(account) : []
  const value = await threadValue(account, meta, raw, files, originals, fieldsOf(meta, times.f), attach)
  const used = originals.filter(file => file.threads.includes(id) || file.generatedThreads?.includes(id))
  return withOriginals(keys, account, used, list => pack(keys, { ...value, files: list }), id)
}

/** 本机全部可以同步的记录。attach 表示同时同步原始文件。 */
export async function scan(account: string, attach: boolean) {
  const prefix = prefixFor(account)
  const found = new Map<string, Found>()
  const metas: Meta[] = JSON.parse(await get<string>(prefix + "threads", chatStore) ?? "[]")
  const index = await listArtifacts(account)
  const files = (await getMany<Artifact | undefined>(index.map(file => artifactKey(account, file.id)), chatStore)).filter(file => !!file)
  const names = await chatStore("readonly", store => promisifyRequest(
    store.getAllKeys(IDBKeyRange.bound(prefix + "messages:", prefix + "messages:\uffff"))))
  const stored = new Set(names.map(name => String(name).slice(prefix.length + "messages:".length)))
  for (const meta of metas) {
    const id = meta.remoteId
    if (!stored.has(id)) continue
    const own = files.filter(file => file.threadId === id)
    found.set("t:" + id, {
      signature: await signThread(meta, own),
      raw: () => get<string>(prefix + "messages:" + id, chatStore),
      pack: (keys, times, raw) => packThread(account, keys, { meta, files: own, raw: raw! }, attach, times),
    })
  }
  const kinds = Object.keys(lists) as Plain[]
  const saved = await getMany<{ id: string }[] | undefined>(kinds.map(kind => prefix + lists[kind]), chatStore)
  for (const [position, kind] of kinds.entries()) for (const item of saved[position] ?? []) {
    found.set(kind + ":" + item.id, { signature: await digest(JSON.stringify(item)), text: JSON.stringify(item),
      pack: (keys, { at }) => packPlain(account, keys, kind, item, attach, at) })
  }
  // 列表和正文只剩一样的对话。两边同时写入时可能这样，要补回来，不能当作已删除。正在删除的除外。
  const removing = JSON.parse(await get<string>(prefix + "pending-thread-deletions", chatStore) ?? "[]") as { remoteId: string }[]
  const lost = new Set([...metas.map(meta => meta.remoteId), ...stored].map(id => "t:" + id)
    .filter(key => !found.has(key) && !removing.some(item => "t:" + item.remoteId === key)))
  return { found, lost }
}

async function packPlain(account: string, keys: Keys, kind: Plain, item: unknown, attach: boolean, at = 0) {
  const data = plainFields(kind, item)
  const used: FileEntry[] = []
  if (kind === "p") {
    const originals = attach ? await listOriginals(account) : []
    for (const file of (data as ReturnType<typeof projectFields>).files) {
      const original = originals.find(entry => entry.id === file.fileId)
      file.fileId = original?.sha256
      if (original && !used.includes(original)) used.push(original)
    }
  }
  // 页面自己记着修改时间，项目和记忆由同步记。
  return withOriginals(keys, account, used, files => pack(keys, { at: kind === "g" ? (data as { updated: number }).updated : at, data, files }))
}

/** 检查并只留下约定的字段。本机读取和收到的内容都经过这里。 */
export function plainFields(kind: Plain, item: unknown): Record<string, unknown> {
  if (kind === "p") return { ...projectFields(item), review: (item as { review?: boolean }).review === true || undefined }
  if (kind === "g") return { ...parsePages([item])[0], id: undefined }
  if (!validMemory(item)) throw new Error("memories")
  const { text, created, source, review } = item
  return { text, created, source, review }
}
