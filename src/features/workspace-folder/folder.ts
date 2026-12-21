import { get, promisifyRequest } from "idb-keyval"
import { chosenText, stale } from "@/features/artifacts/code/changes"
import { loadArtifact } from "@/features/artifacts/store"
import { fileKind, relativePath, unavailable, type Artifact, type FileScope } from "@/features/artifacts/types"
import { getAccountId, getSession } from "@/lib/api/session"
import { chatStore, prefixFor } from "@/lib/storage"
import { redactCredentials } from "@/runtime/tasks/redact"
import { gitignore } from "./gitignore"

export type Directory = FileSystemDirectoryHandle & {
  requestPermission(options: { mode: "readwrite" }): Promise<PermissionState>
}
declare global {
  interface Window { showDirectoryPicker?(options: { mode: "readwrite" }): Promise<Directory> }
}
type LocalFile = { name: string; text: string; original?: FileSystemFileHandle }
export type Folder = { name: string; root?: Directory; files: LocalFile[]; skipped: string[]; instructions?: string }

const MB = 1024 * 1024
const blocked = (segment: string) => /^(?:\.|node_modules$|dist$|config\.yml$)/i.test(segment)
const decode = async (file: File) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())

// 用同一套规则筛选目录句柄与只读上传。先取文件名和大小，符合要求才读正文。
export async function readFolder(input: Directory | File[], signal: AbortSignal): Promise<Folder> {
  const key = getSession()?.apiKey
  const root = Array.isArray(input) ? undefined : input
  const name = Array.isArray(input) ? input[0]?.webkitRelativePath.split("/")[0] : input.name
  if (!name || blocked(name) || /[/:\\]/.test(name)) throw new Error(unavailable)
  const folder: Folder = { name: redactCredentials(name, key), root, files: [], skipped: [] }
  const entries: [string, File | FileSystemFileHandle][] = []
  async function visit(dir: FileSystemDirectoryHandle, prefix: string) {
    for await (const [segment, entry] of dir.entries()) {
      signal.throwIfAborted()
      const path = prefix + segment
      if (segment !== entry.name || segment.includes("/") || blocked(segment) && path !== ".gitignore") continue
      if (entry.kind === "file") entries.push([path, entry])
      else {
        try { relativePath(path) } catch { continue }
        await visit(entry, path + "/")
      }
    }
  }
  if (Array.isArray(input)) {
    for (const file of input) {
      const [base, ...parts] = file.webkitRelativePath.split("/")
      if (base === name && parts.at(-1) === file.name) entries.push([parts.join("/"), file])
    }
  } else await visit(input, "")
  let count = 0, total = 0
  let ignored = gitignore("")
  const seen = new Set<string>()
  const order = (path: string) => path === ".gitignore" ? 0 : path === "AGENTS.md" ? 1 : 2
  entries.sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
  for (const [path, entry] of entries) {
    signal.throwIfAborted()
    const rules = path === ".gitignore"
    let code = false
    if (!rules) {
      if (path.split("/").some(blocked) || ignored(path) || path !== redactCredentials(path, key)) continue
      try { code = fileKind(path) === "code" } catch { continue }
    }
    const lower = path.toLowerCase()
    if (seen.has(lower)) { folder.skipped.push(path); continue }
    seen.add(lower)
    try {
      const original = code && "getFile" in entry ? entry : undefined
      const file = "getFile" in entry ? await entry.getFile() : entry
      if (file.size > MB || count >= 2000 || total + file.size > 20 * MB) throw new Error(unavailable)
      count++
      total += file.size
      const text = await decode(file)
      if (/[^\P{Cc}\t\n\r\f]/u.test(text)) throw new Error(unavailable)
      if (rules) ignored = gitignore(text.replace(/^\uFEFF/, ""))
      else if (path === "AGENTS.md") folder.instructions = redactCredentials(text, key)
      else if (redactCredentials(text, key) !== text) folder.skipped.push(path)
      else folder.files.push({ name: path, text, original })
    } catch {
      if (rules) throw new Error("无法读取 .gitignore，已停止打开文件夹。")
      folder.skipped.push(path)
    }
  }
  return folder
}

type Grant = { account: string; threadId: string; group: string; root: Directory
  files: { name: string; source: string; original: FileSystemFileHandle }[] }
const temporary = new Map<string, Grant>()
const grantKey = (scope: FileScope) => prefixFor(scope.account) + "folder:" + scope.threadId
export function forgetFolder(scope: FileScope) { temporary.delete(grantKey(scope)) }

// 独立于可备份的副本。每个会话只保留最后一次显式提交的目录及对应任务的原始授权。
export async function bindFolder(scope: FileScope, group: string, folder: Folder, offset: number) {
  if (getAccountId() !== scope.account) throw new Error(unavailable)
  const { account, threadId } = scope
  const key = grantKey(scope)
  const grant = folder.root && { account, threadId, group, root: folder.root,
    files: folder.files.flatMap(({ name, original }, i) => original && fileKind(name) === "code"
      ? [{ name, source: "F" + (offset + i + 1), original }] : []) }
  if (scope.temporary) {
    if (grant?.files.length) temporary.set(key, grant)
    else temporary.delete(key)
    return
  }
  await chatStore("readwrite", async store => {
    const threads: { remoteId: string }[] = JSON.parse(await promisifyRequest(store.get(prefixFor(account) + "threads")) ?? "[]")
    if (!threads.some(t => t.remoteId === threadId) || getAccountId() !== account) throw new Error(unavailable)
    if (grant?.files.length) store.put(grant, key)
    else store.delete(key)
    await promisifyRequest(store.transaction)
  })
}

export async function folderGrant(scope: FileScope, group: string) {
  const key = grantKey(scope)
  const saved = scope.temporary ? temporary.get(key) : await get<Grant>(key, chatStore)
  if (saved?.group === group && saved.account === scope.account && getAccountId() === scope.account &&
      saved.threadId === scope.threadId && saved.root?.kind === "directory" &&
      typeof saved.root.requestPermission === "function" && Array.isArray(saved.files)) return saved
}

export function writable(grant: Grant, file: Artifact) {
  if (file.group !== grant.group || file.threadId !== grant.threadId || file.review?.decision !== "kept" ||
      file.review.content === undefined || file.review.base !== 1 || file.version !== 1) return
  return grant.files.find(item => item?.name === file.name && item.source === file.review!.source &&
    item.original?.kind === "file" && item.original.name === file.name.split("/").at(-1))
}

export async function writeFolder(scope: FileScope, grant: Grant, files: Artifact[], current: () => boolean) {
  const conflict = "文件已更改或不存在，未覆盖。"
  const results: { name: string; status: "已写回" | typeof conflict | "无法写回文件。" }[] = []
  for (const file of files) {
    const source = writable(grant, file)
    if (!source) continue
    const { name } = file
    try {
      const saved = await folderGrant(scope, grant.group)
      if (!saved || !current() || !writable(saved, file) || fileKind(name) !== "code" ||
          name.split("/").some(blocked) || !await grant.root.isSameEntry(saved.root)) throw new Error(unavailable)
      let dir: FileSystemDirectoryHandle = saved.root
      const parts = name.split("/")
      const leaf = parts.pop()!
      for (const segment of parts) dir = await dir.getDirectoryHandle(segment)
      const handle = await dir.getFileHandle(leaf)
      const latest = await loadArtifact(scope, file.id)
      if (!writable(grant, latest) || latest.review!.revision !== file.review!.revision ||
          latest.name !== name || chosenText(latest) !== chosenText(file) || !current()) throw new Error(stale)
      const expected = new TextEncoder().encode(latest.versions[0].text)
      const checkOriginal = async () => {
        const original = await handle.getFile()
        if (original.size !== expected.length ||
            new Uint8Array(await original.arrayBuffer()).some((byte, i) => byte !== expected[i])) throw new Error(conflict)
      }
      if (!await handle.isSameEntry(source.original)) throw new Error(conflict)
      await checkOriginal()
      if (!current()) throw new Error(stale)
      const stream = await handle.createWritable()
      try {
        await stream.write(chosenText(latest))
        // 暂存期间原件可能变化，复读时也可能撤销决定或更换目录。
        await checkOriginal()
        const [decision, access] = await Promise.all([loadArtifact(scope, file.id), folderGrant(scope, grant.group)])
        if (!access || decision.review?.revision !== latest.review!.revision ||
            !writable(access, decision) || !current()) throw new Error(stale)
      } catch (error) {
        await stream.abort()
        throw error
      }
      await stream.close()
      results.push({ name, status: "已写回" })
    } catch (error) {
      results.push({ name, status: error instanceof DOMException && error.name === "NotFoundError" ||
        error instanceof Error && error.message === conflict ? conflict : "无法写回文件。" })
    }
  }
  return results
}
