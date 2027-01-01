import { FileProblem } from "@/lib/files"
import { readState, saveState, SyncError, type Config, type Entry, type Gone, type Manifest, type State } from "./config"
import { BadData, digest, nameOf, open, openText, readVault, seal, type Bytes, type Keys } from "./crypto"
import { DavError, openDrive, type Files } from "./dav"
import { compare, join, mergePlain, mergeThreads, stable, type PlainValue, type ThreadValue, type Vector } from "./merge"
import { kindOf, refsIn, scan, type Fetch, type Packed, type Times } from "./records"
import { removeThread, writePlain, writeThread, type Written } from "./write"

const day = 24 * 60 * 60_000
const keepUnused = 7 * day
const keepGone = 365 * day
const packSize = 512 * 1024
const parallel = 4

async function pool<T>(items: T[], run: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try { await run(item) } catch (error) {
        queue.length = 0
        throw error
      }
    }
  }))
}

const objectPath = (id: string) => "objects/" + id.slice(0, 2) + "/" + id
const entryRefs = ({ o, b = [] }: Entry) => [o, ...b]
const copyContent = { p: ["name", "instructions", "files"], g: ["title", "blocks"], m: ["text"] }

export type Result = {
  /** 改动过的对话，界面据此刷新。 */
  threads: string[]
  changed: boolean
  /** 没能处理的记录数。 */
  skipped: number
  /** 下次要重新检查的对话：正在生成、刚刚改过或没能处理。 */
  retry: string[]
  problem?: FileProblem
}
export type Options = {
  config: Config
  signal: AbortSignal
  /** 本页改过的对话。没有给出时逐个检查全部对话。 */
  dirty?: ReadonlySet<string>
  /** 正在生成的对话先不写入。 */
  busy(): Promise<ReadonlySet<string>>
  progress(done: number, total: number): void
}

export async function synchronize(account: string, { config, signal, dirty, busy, progress }: Options): Promise<Result> {
  const { keys } = config
  const files = openDrive(config.drive, signal)
  const state = await readState(account)
  if (!state) throw new SyncError("stopped")
  const { device } = state
  const result: Result = { threads: [], changed: false, skipped: 0, retry: [] }
  const save = () => saveState(account, config, state)

  const vault = await files.get("vault.json").catch(error => {
    if (error instanceof DavError && error.problem === "missing") throw new SyncError("missing")
    throw error
  })
  if (readVault(vault).id !== config.vault) throw new SyncError("replaced")
  const complete = await readOthers(files, keys, state)
  const others = Object.values(state.others).map(other => other.manifest)
  const latest = [state, ...others].reduce((a, b) => b.originals.at > a.originals.at ? b : a).originals
  // 换了是否同步原始文件，已有的记录都要重新检查一遍。
  if (state.originals.on !== latest.on) for (const entry of Object.values(state.records)) entry.m = ""
  state.originals = { ...latest }
  const attach = latest.on

  const before = new Set(Object.values(state.records).flatMap(entryRefs))
  const { found, lost } = await scan(account, attach)
  const running = await busy()
  const read = reader(files, keys)
  const uploads: { key: string; entry: State["records"][string]; packed: Packed }[] = []
  const copies: { key: string; root: string; c: Vector }[] = []

  const incoming = new Map<string, ({ gone?: undefined } & Entry | { gone: Gone; c: Vector })[]>()
  for (const { records, gone } of others) {
    for (const [key, entry] of Object.entries(records)) incoming.set(key, [...incoming.get(key) ?? [], entry])
    for (const [key, entry] of Object.entries(gone)) incoming.set(key, [...incoming.get(key) ?? [], { gone: entry, c: entry.c }])
  }

  /** 处理一条记录：先看本机有没有改，再与其他设备的合并，最后写回本机。返回 false 表示这次没有处理。 */
  async function settle(key: string): Promise<boolean> {
    const item = found.get(key)
    const saved = state!.records[key]
    const gone = state!.gone[key]
    let now: { c: Vector; live: boolean; v?: string; o?: string; b?: string[]; root?: string; t?: number } =
      saved ? { c: saved.c, live: true, v: saved.v, o: saved.o, b: saved.b } : { c: gone?.c ?? {}, live: false, t: gone?.t }
    let local: { v: string; packed: Packed } | undefined
    let d = saved?.d
    if (item) {
      const check = !saved || item.signature !== saved.m || item.raw && (!dirty || dirty.has(key.slice(2)))
      const raw = check ? await item.raw?.() : undefined
      if (check && item.raw) d = raw && await digest(raw)
      if (check && (!saved || item.signature !== saved.m || d !== saved.d)) {
        let packed = await item.pack(keys, saved ?? {}, raw)
        let v = await nameOf(keys, packed.root)
        if (v !== saved?.v && saved?.at !== undefined && kindOf(key) !== "g") {
          packed = await item.pack(keys, { at: Math.max(Date.now(), saved.at + 1) }, raw)
          v = await nameOf(keys, packed.root)
        }
        local = { v, packed }
        if (v !== saved?.v) now = { c: { ...now.c, [device]: (now.c[device] ?? 0) + 1 }, live: true, v, root: packed.root }
      }
    } else if (saved && !lost.has(key)) now = { c: { ...saved.c, [device]: (saved.c[device] ?? 0) + 1 }, live: false, t: Date.now() }

    // 本机现在的内容。与最终结果不同时才写回。
    const mine = item ? local?.v ?? saved?.v : undefined
    for (const other of incoming.get(key) ?? []) {
      const order = compare(other.c, now.c)
      if (order === "before" || order === "same" && (other.gone ? !now.live : now.v === other.v)) continue
      const c = join(now.c, other.c)
      if (other.gone) {
        // 一边删除，另一边没动就删除，另一边又改过就保留。
        now = now.live && order !== "after" ? { ...now, c } : { c, live: false, t: Math.max(other.gone.t, now.t ?? 0) }
      } else if (!now.live || order === "after" || now.v === other.v) {
        now = { c, live: true, v: other.v, o: other.o, b: other.b }
      } else {
        const [a, b] = await Promise.all([now.root ?? local?.packed.root ?? read.root(key, now as Entry), read.root(key, other)])
        const merged = await merge(key, a, b)
        const v = await nameOf(keys, merged)
        // 合并结果与已有的某一份相同时，直接用那一份，不重复上传。
        const same = v === other.v ? other : v === now.v ? now : undefined
        now = { c, live: true, v, o: same?.o, b: same?.b, root: merged }
      }
    }

    let written: Written = item ? { m: item.signature, d } : undefined
    if (now.live ? now.v !== mine : mine !== undefined) {
      if (kindOf(key) === "t" && running.has(key.slice(2))) return false
      if (!now.live) {
        const removed = kindOf(key) === "t" ? await removeThread(account, key, d) : await writePlain(account, key, undefined, item?.text, attach, read.file)
        if (!removed) return false
      } else {
        const root = now.root ?? await read.root(key, now as Entry)
        written = kindOf(key) === "t" ? await writeThread(account, keys, key, root, attach, read.file)
          : await writePlain(account, key, root, item?.text, attach, read.file)
        if (!written) return false
        now.root = root
      }
      result.changed = true
      if (kindOf(key) === "t") result.threads.push(key.slice(2))
    }

    if (!now.live) {
      delete state!.records[key]
      state!.gone[key] = { t: now.t ?? Date.now(), c: now.c }
      return true
    }
    delete state!.gone[key]
    const root = now.root ?? (now.v === saved?.v ? undefined : now.v === local?.v ? local!.packed.root : await read.root(key, now as Entry))
    const times: Times = root === undefined ? { f: saved!.f, at: saved!.at }
      : kindOf(key) === "t" ? { f: (JSON.parse(root) as ThreadValue).fields } : { at: (JSON.parse(root) as PlainValue).at }
    const entry = { v: now.v!, o: now.o ?? "", b: now.b, c: now.c, ...times, m: written!.m, d: written!.d }
    if (now.o) state!.records[key] = entry
    else uploads.push({ key, entry, packed: { root: root!, blobs: local?.packed.blobs ?? new Map() } })
    return true
  }

  /** 两台设备都改过。项目、页面和记忆取较晚的，另一份另存为副本。 */
  async function merge(key: string, a: string, b: string) {
    const kind = kindOf(key)
    if (kind === "t") return stable(mergeThreads(JSON.parse(a), JSON.parse(b)))
    const { value, copy } = mergePlain(JSON.parse(a), JSON.parse(b), data => copyContent[kind].map(name => data[name]))
    if (copy) {
      const label = kind === "p" ? "name" : "title"
      const data = kind === "m" ? { ...copy.data, review: true } : { ...copy.data, [label]: copy.data[label] + "（冲突副本）" }
      // 编号由内容算出，两台设备同时处理时不会多存一份。
      const root = stable({ ...copy, data })
      copies.push({ key: kind + ":" + await nameOf(keys, key + root), root, c: { [device]: 1 } })
    }
    return stable(value)
  }

  const names = [...new Set([...found.keys(), ...Object.keys(state.records), ...Object.keys(state.gone), ...incoming.keys()])]
  const order = "pgmt"
  let done = 0
  let total = names.length
  async function attempt(key: string, run: () => Promise<boolean>) {
    try {
      if (!await run()) result.retry.push(key.slice(2))
    } catch (error) {
      // 网络和网盘的问题停止整次同步。单条记录损坏或本机放不下时跳过，其余照常。
      if (signal.aborted || error instanceof SyncError || error instanceof DavError && error.problem !== "missing") throw error
      result.skipped++
      result.retry.push(key.slice(2))
      if (error instanceof FileProblem) result.problem = error
    }
    progress(++done, total)
  }
  for (const kind of order) {
    await pool(names.filter(key => key.startsWith(kind + ":")).sort((a, b) => objectOf(a) < objectOf(b) ? -1 : 1), key => attempt(key, () => settle(key)))
  }
  function objectOf(key: string) {
    return state!.records[key]?.o ?? (incoming.get(key)?.find(entry => !entry.gone) as Entry | undefined)?.o ?? ""
  }
  total += copies.length
  for (const { key, root, c } of copies) await attempt(key, async () => {
    if (found.has(key) || state.records[key] || state.gone[key]) return true
    const written = await writePlain(account, key, root, undefined, attach, read.file)
    if (!written) return false
    result.changed = true
    uploads.push({ key, entry: { v: await nameOf(keys, root), o: "", c, at: (JSON.parse(root) as PlainValue).at, m: written.m }, packed: { root, blobs: new Map() } })
    return true
  })
  await save()

  // 中断时记下已经传好的文件，下次接着传。
  await upload().catch(async error => { await save(); throw error })
  tidy(before)
  await publish()
  if (complete) await clean()
  return result

  async function upload() {
    const known = new Set([...Object.values(state!.records), ...others.flatMap(({ records }) => Object.values(records))].flatMap(entryRefs))
    // 上次没传完就中断时已经传好的部分，不用重传。
    for (const [id, time] of Object.entries(state!.unused)) if (Date.now() - time < day) known.add(id)
    const folders = new Set([...known].map(id => id.slice(0, 2)))
    const sent = new Map<string, Promise<void>>()
    function put(id: string, content: () => Promise<string | Bytes>) {
      if (known.has(id)) return
      let job = sent.get(id)
      if (!job) sent.set(id, job = (async () => {
        const path = objectPath(id)
        const body = await seal(keys, path, await content())
        if (!folders.has(id.slice(0, 2))) {
          await files.mkdir("objects/" + id.slice(0, 2))
          folders.add(id.slice(0, 2))
        }
        await files.put(path, body).catch(async error => {
          if (!(error instanceof DavError && error.problem === "missing")) throw error
          // 目录被人删掉了，补上再传一次。
          for (const name of ["", "objects", "objects/" + id.slice(0, 2)]) await files.mkdir(name)
          await files.put(path, body)
        })
        state!.unused[id] = Date.now()
      })())
      return job
    }
    let batch: typeof uploads = []
    let size = 0
    async function flush() {
      if (!batch.length) return
      const items = batch
      batch = []
      size = 0
      const content = JSON.stringify(Object.fromEntries(items.map(({ key, packed }) => [key, packed.root])))
      const id = await nameOf(keys, content)
      await put(id, async () => content)
      for (const { key, entry, packed } of items) {
        const refs = refsIn(packed.root)
        state!.records[key] = { ...entry, o: id, ...refs.length && { b: refs } }
      }
      await save()
    }
    total += uploads.length
    for (const item of uploads) {
      try {
        await pool(refsIn(item.packed.root), async id => {
          const content = item.packed.blobs.get(id) ?? (() => read.file(id))
          await put(id, content)
        })
      } catch (error) {
        // 单个文件超过网盘或本站的大小上限时跳过这条记录。
        if (!(error instanceof DavError && error.problem === "large")) throw error
        result.skipped++
        result.retry.push(item.key.slice(2))
        continue
      }
      batch.push(item)
      size += item.packed.root.length
      if (size > packSize) await flush()
      progress(++done, total)
    }
    await flush()
  }

  /** 记下本设备不再引用的文件。 */
  function tidy(previous: Set<string>) {
    const now = new Set(Object.values(state!.records).flatMap(entryRefs))
    for (const id of previous) if (!now.has(id)) state!.unused[id] ??= Date.now()
    for (const id of Object.keys(state!.unused)) if (now.has(id)) delete state!.unused[id]
    for (const [key, { t }] of Object.entries(state!.gone)) if (Date.now() - t > keepGone) delete state!.gone[key]
  }

  async function publish() {
    const records = Object.fromEntries(Object.entries(state!.records).map(([key, { v, o, b, c }]) => [key, { v, o, b, c }]))
    const content = { format: 1 as const, records, gone: state!.gone, unused: state!.unused, originals: state!.originals }
    const mark = await digest(stable(content))
    if (state!.published?.digest === mark && Date.now() - state!.published.time < 30 * day) return save()
    const time = Date.now()
    const path = "devices/" + device
    await files.put(path, await seal(keys, path, JSON.stringify({ ...content, time } satisfies Manifest)))
    state!.published = { digest: mark, time }
    await save()
  }

  /** 清理没有设备再引用的文件，和一年没有同步过的设备。 */
  async function clean() {
    const now = Date.now()
    for (const [id, { manifest }] of Object.entries(state!.others)) {
      if (now - manifest.time < keepGone) continue
      await files.remove("devices/" + id)
      delete state!.others[id]
    }
    const used = new Set(Object.values(state!.others).flatMap(({ manifest }) => Object.values(manifest.records)).flatMap(entryRefs))
    const old = Object.entries(state!.unused).filter(([, time]) => now - time > keepUnused).map(([id]) => id)
    await pool(old, async id => {
      if (!used.has(id)) await files.remove(objectPath(id))
      delete state!.unused[id]
    })
    if (old.length) await save()
  }
}

/** 读取其他设备的清单，只取有变化的。返回是否全部读到，没读全时不清理文件。 */
async function readOthers(files: Files, keys: Keys, state: State) {
  const listed = (await files.list("devices/")).filter(({ name }) => /^[0-9a-f]{16}$/.test(name))
  // 本设备的清单被人删掉时重新写一份。
  if (!listed.some(({ name }) => name === state.device)) state.published = undefined
  for (const id of Object.keys(state.others)) if (!listed.some(({ name }) => name === id)) delete state.others[id]
  let complete = true
  await pool(listed.filter(({ name, tag }) => name !== state.device && (!tag || state.others[name]?.tag !== tag)), async ({ name, tag }) => {
    const path = "devices/" + name
    try {
      const manifest: Manifest = JSON.parse(await openText(keys, path, await files.get(path)))
      if (manifest.format !== 1) throw new BadData()
      state.others[name] = { tag, manifest }
    } catch (error) {
      // 另一台设备可能正在写入，下次再读。
      if (!(error instanceof BadData || error instanceof SyntaxError || error instanceof DavError && error.problem === "missing")) throw error
      complete = false
    }
  })
  return complete
}

/** 下载并解密。同一个文件里常有多条记录，最近用过的留在内存里。 */
function reader(files: Files, keys: Keys) {
  const cache = new Map<string, Promise<Record<string, string>>>()
  const file: Fetch = async id => {
    const path = objectPath(id)
    return open(keys, path, await files.get(path))
  }
  function pack(id: string) {
    let job = cache.get(id)
    if (!job) {
      job = file(id).then(bytes => JSON.parse(new TextDecoder().decode(bytes)))
      cache.set(id, job)
      if (cache.size > 8) cache.delete(cache.keys().next().value!)
    }
    return job
  }
  return {
    file,
    async root(key: string, entry: Entry) {
      const root = (await pack(entry.o))[key]
      if (typeof root !== "string" || await nameOf(keys, root) !== entry.v) throw new BadData()
      return root
    },
  }
}
