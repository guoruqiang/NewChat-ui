import { useSyncExternalStore } from "react"
import { threadLock } from "@/features/schedule/runner"
import { viewers } from "@/lib/image-progress"
import { loadPart } from "@/lib/lazy"
import { refreshProjects } from "@/lib/projects"
import { pageChanges } from "@/features/pages/store"
import { memoryChanges, messageChanges, onHistoryRemoval, syncWrites } from "@/lib/storage"
import { channelName, readConfig, readStatus, saveStatus, SyncError, syncLock, type Checked, type Config, type Failure, type Notice, type Status } from "./config"
import { DavError } from "./dav"

/** 界面显示的内容。config 为空表示没有开启。 */
export type View = { ready: boolean; config?: Config; status: Status; running?: { done: number; total: number } }

const minute = 60_000
const afterAnswer = minute / 2
// 这些问题重试没有用，账号错误反复重试还可能被网盘锁定。等用户点「立即同步」或重新设置。
const needsUser: Failure["problem"][] = ["account", "denied", "redirect", "missing", "replaced"]

const listeners = new Set<() => void>()
const empty: View = { ready: false, status: {} }
let view = empty
function show(next: Partial<View>) {
  view = { ...view, ...next }
  listeners.forEach(fn => fn())
}
export function useSync() {
  return useSyncExternalStore(fn => {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }, () => view)
}

let manual: (() => void) | undefined
/** 立即检查并同步全部内容。 */
export const syncNow = () => manual?.()
let halt: (() => void) | undefined
/** 停下本页正在进行的同步，不改设置。 */
export const stopSyncing = () => halt?.()

/** 同步要用到的浏览器接口，较旧的浏览器没有。 */
export const syncSupported = () => !!navigator.locks && typeof CompressionStream !== "undefined" && typeof BroadcastChannel !== "undefined"

// 正在生成的对话先不写入。包括其他标签页里的。
async function busy() {
  const ids = new Set<string>()
  for (const viewer of viewers) {
    const id = viewer.threadId()
    if (id && viewer.live()) ids.add(id)
  }
  const prefix = threadLock("")
  for (const { name } of (await navigator.locks.query()).held ?? []) {
    if (name?.startsWith(prefix)) ids.add(name.slice(prefix.length))
  }
  return ids
}

function failureOf(error: unknown): Failure {
  if (error instanceof DavError) return { problem: error.problem, status: error.status, detail: error.message || undefined }
  return { problem: error instanceof SyncError ? error.reason : "unknown" }
}

/** 每个标签页各开一个，同一时间只有一个标签页执行。返回停止函数。 */
export function startSync(account: string) {
  const channel = new BroadcastChannel(channelName(account))
  // 改过的对话和时间。打开页面之前的改动不知道，第一次逐个检查全部对话。
  const dirty = new Map<string, number>()
  let full = Date.now()
  let timer: number | undefined
  let failures = 0
  // 网盘要求等待时，在这之前不自动重试。
  let resume = 0
  let closed = false
  let again = false
  let job: { stop: AbortController; end: Promise<void> } | undefined
  // 同步期间改过的对话，包括同步自己写入的。
  let touched = new Set<string>()
  const put = (next: Partial<View>) => { if (!closed) show(next) }
  const blocked = () => !!view.status.failure && needsUser.includes(view.status.failure.problem)

  function later(wait: number) {
    window.clearTimeout(timer)
    if (closed || blocked()) return
    timer = window.setTimeout(() => {
      // 回答还在生成时等它写完。
      if ([...viewers].some(viewer => viewer.live())) later(afterAnswer)
      else void run()
    }, Math.max(wait, resume - Date.now()))
  }
  function settle({ from, ids, retry }: Checked) {
    for (const [id, time] of dirty) if (time < from && (!ids || ids.includes(id))) dirty.delete(id)
    if (!ids && full < from) full = 0
    if (!full && !dirty.size) window.clearTimeout(timer)
    for (const id of retry) dirty.set(id, dirty.get(id) ?? from)
  }
  const written = (threads: string[]) => syncWrites.dispatchEvent(new CustomEvent(account, { detail: threads }))

  function run(all = false) {
    const { config } = view
    // 正在同步时又要求检查全部内容，做完这次再来一次。
    if (job && all) again = true
    if (closed || job || !config) return
    if (all) full = Date.now()
    window.clearTimeout(timer)
    touched = new Set()
    const stop = new AbortController()
    // 手动点击时排队等另一个标签页做完。自动触发时先让它做，稍后再看还有没有剩下的。
    const end = navigator.locks.request(syncLock(account), all ? { signal: stop.signal } : { ifAvailable: true }, async lock => {
      if (lock) await attempt(config, stop.signal)
      else later(afterAnswer)
    }).catch(() => {}).then(() => {
      job = undefined
      put({ running: undefined })
      if (!again) return
      again = false
      void run(true)
    })
    job = { stop, end }
    put({ running: { done: 0, total: 0 } })
    return end
  }

  async function attempt(config: Config, signal: AbortSignal) {
    const from = Date.now()
    const ids = full ? undefined : new Set(dirty.keys())
    let status: Status
    try {
      const { synchronize } = await loadPart(() => import("./engine"))
      const result = await synchronize(account, {
        config, signal, dirty: ids, busy,
        progress: (done, total) => put({ running: { done, total } }),
      })
      failures = resume = 0
      const checked: Checked = { from, ids: ids && [...ids], retry: result.retry, written: result.changed ? result.threads : undefined }
      settle(checked)
      channel.postMessage({ checked } satisfies Notice)
      if (checked.written) written(checked.written)
      status = { done: Date.now(), skipped: result.skipped, storage: result.problem?.message }
      put({ status })
      if ([...touched].some(id => !result.threads.includes(id))) later(afterAnswer)
    } catch (error) {
      // 中断前可能已经写回了一部分。
      if (touched.size) written([...touched])
      if (signal.aborted) return
      const failure = failureOf(error)
      if (failure.problem === "stopped") return
      status = { ...view.status, failure }
      put({ status })
      const wait = error instanceof DavError && error.wait || 0
      resume = Date.now() + Math.max(wait * 1000, minute * 2 ** Math.min(failures++, 5))
      later(0)
    }
    await saveStatus(account, status).catch(() => {})
    channel.postMessage({ status } satisfies Notice)
  }

  async function load() {
    const [config, status = {}] = await Promise.all([readConfig(account), readStatus(account)])
    put({ ready: true, config, status })
  }
  // 设置在这个或别的标签页改过。正在进行的同步先停下来。
  async function reset() {
    again = false
    job?.stop.abort()
    await job?.end
    dirty.clear()
    failures = resume = 0
    await load()
    void run(true)
  }

  const change = (event: Event) => {
    const id = (event as CustomEvent<string>).detail
    dirty.set(id, Date.now())
    if (!view.config) return
    channel.postMessage({ dirty: id } satisfies Notice)
    if (job) touched.add(id)
    else later(afterAnswer)
  }
  const visible = () => {
    if (document.visibilityState !== "visible" || blocked() || Date.now() < resume) return
    if (full || dirty.size || Date.now() - (view.status.done ?? 0) > minute) void run()
  }
  const online = () => { if (view.status.failure?.problem === "network") void run() }
  channel.onmessage = ({ data }: MessageEvent<Notice>) => {
    if ("config" in data) void reset()
    else if ("dirty" in data) dirty.set(data.dirty, Date.now())
    else if ("status" in data) put({ status: data.status })
    else {
      settle(data.checked)
      if (!data.checked.written) return
      written(data.checked.written)
      refreshProjects(account)
      for (const changes of [pageChanges, memoryChanges]) changes.dispatchEvent(new Event(account))
    }
  }
  messageChanges.addEventListener(account, change)
  document.addEventListener("visibilitychange", visible)
  window.addEventListener("online", online)
  const removed = onHistoryRemoval(account, undefined, () => job?.stop.abort())
  manual = () => void run(true)
  halt = () => { again = false; job?.stop.abort() }
  // 上次是账号错误时，重新打开页面会再试一次。
  void load().then(() => run(), () => put({ ready: true }))

  return () => {
    closed = true
    job?.stop.abort()
    window.clearTimeout(timer)
    channel.close()
    removed()
    messageChanges.removeEventListener(account, change)
    document.removeEventListener("visibilitychange", visible)
    window.removeEventListener("online", online)
    manual = halt = undefined
    show(empty)
  }
}
