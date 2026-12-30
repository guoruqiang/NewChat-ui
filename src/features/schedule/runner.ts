import { createContext, useEffect, useSyncExternalStore } from "react"
import type { ThreadHistoryAdapter, ThreadListRuntime } from "@assistant-ui/react"
import { ownsSavedKey } from "@/features/auth/auth-store"
import { efforts, preference, savePreference, subscribe, useFeature } from "@/lib/chat-options"
import { getSession } from "@/lib/api/session"
import { historyErrors, onHistoryRemoval, prefixFor } from "@/lib/storage"
import { redactCredentials } from "@/runtime/tasks/redact"

export type Schedule = {
  id: string; threadId: string; prompt: string; every?: number; at?: string
  effort: string; model: string; paused: boolean; lastRun?: number; missed: number
}
export const ScheduleContext = createContext<ThreadListRuntime | null>(null)
const key = (account: string) => prefixFor(account) + "schedules"

export function validSchedule(s: Schedule) {
  return s && [s.id, s.threadId, s.model, s.prompt].every(value =>
    typeof value === "string" && value.trim() && redactCredentials(value, getSession()?.apiKey) === value) &&
    typeof s.paused === "boolean" && Number.isSafeInteger(s.missed) && s.missed >= 0 &&
    (s.lastRun === undefined || Number.isSafeInteger(s.lastRun) && s.lastRun >= 0 && s.lastRun <= 8.64e15) &&
    efforts.some(e => e.id === s.effort) &&
    (s.every === undefined ? typeof s.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.at)
      : s.at === undefined && Number.isSafeInteger(s.every) && s.every >= 15)
}

export function parseSchedules(raw: string | null, strict = false): Schedule[] {
  if (!raw) return []
  let data: unknown
  try { data = JSON.parse(raw) } catch { data = null }
  const valid = Array.isArray(data) ? data.filter(validSchedule) : []
  if (strict && (!Array.isArray(data) || data.length !== valid.length)) throw new Error("schedules")
  return valid
}

export function readSchedules(account: string) {
  return parseSchedules(localStorage.getItem(key(account)), true)
}

export function saveSchedules(account: string, list: Schedule[]) {
  savePreference(key(account), list.length ? JSON.stringify(list) : "", true)
}

export function useSchedules(account?: string) {
  return useSyncExternalStore(subscribe, () => preference(account && key(account)))
}

export function nextTime(schedule: Schedule, from = schedule.lastRun ?? Date.now()) {
  if (schedule.every) return from + schedule.every * 60_000
  const next = new Date(from)
  const [hour, minute] = schedule.at!.split(":").map(Number)
  next.setHours(hour, minute, 0, 0)
  if (next.getTime() <= from) next.setDate(next.getDate() + 1)
  return next.getTime()
}

function missed(schedule: Schedule) {
  const first = nextTime(schedule)
  if (first > Date.now()) return 0
  if (schedule.every) return 1 + Math.floor((Date.now() - first) / (schedule.every * 60_000))
  // 按本地日历计数，跨夏令时时一天不一定是 24 小时。
  const date = new Date()
  const [hour, minute] = schedule.at!.split(":").map(Number)
  date.setHours(hour, minute, 0, 0)
  if (date.getTime() > Date.now()) date.setDate(date.getDate() - 1)
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  return 1 + (day(date) - day(new Date(first))) / 86_400_000
}

export async function checkDue(account: string, threads: ThreadListRuntime, startup: boolean) {
  const list = readSchedules(account)
  if (startup) {
    let changed = false
    for (const item of list) {
      if (item.paused) continue
      const count = missed(item)
      if (count || item.lastRun === undefined) {
        item.missed += count
        item.lastRun = item.every && item.lastRun !== undefined ? item.lastRun + count * item.every * 60_000 : Date.now()
        changed = true
      }
    }
    if (changed) saveSchedules(account, list)
    return
  }
  // 同一个标签内逐项挂载，避免两个冷会话同时切换。
  for (const item of list) {
    if (!item.paused && nextTime(item) <= Date.now()) {
      try { await (await import("./run")).runCheck(account, threads, item) }
      catch { failed() }
    }
  }
}

export const histories = new Map<string, ThreadHistoryAdapter>()
export const threadLock = (id: string) => "schedule-thread:" + id
const failed = () => historyErrors.dispatchEvent(new Event("error"))

export function useScheduleRunner(account: string, threads: ThreadListRuntime) {
  const [enabled] = useFeature("schedule")
  const raw = useSchedules(account)
  useEffect(() => {
    if (!raw) return
    const remove = (id?: string) => {
      try { saveSchedules(account, id ? readSchedules(account).filter(s => s.threadId !== id) : []) }
      catch { failed() }
    }
    const clear = onHistoryRemoval(account, undefined, () => remove())
    const removers = parseSchedules(raw).map(({ threadId }) => onHistoryRemoval(account, threadId, () => remove(threadId)))
    return () => { clear(); removers.forEach(remove => remove()) }
  }, [account, raw])
  useEffect(() => {
    const active = () => {
      const current = getSession()
      return current?.accountId === account && ownsSavedKey(current)
    }
    if (!enabled || !navigator.locks || !active()) return
    let checked = Date.now()
    const tick = () => {
      checked = Date.now()
      if (preference(key(account))) void checkDue(account, threads, false).catch(failed)
    }
    // 首个标签独占至关闭，其他标签排队接手，不把已到期或正在顺延的检查算作错过。
    const name = "schedule-open:" + account
    const controller = new AbortController()
    const life = new Promise<void>(done => controller.signal.onabort = () => done())
    // 只有一个标签计时。后台标签可能被系统冻结，所以切到前台的标签直接接管，被接管的排队等它关闭。
    let attempt: AbortController | undefined
    let leading = false
    const lead = (steal: boolean) => {
      attempt?.abort()
      if (controller.signal.aborted) return
      const current = attempt = new AbortController()
      const { signal } = current
      void navigator.locks.request(name + ":timer", steal ? { steal } : { signal }, () => new Promise<void>(done => {
        if (signal.aborted) return done()
        leading = true
        const timer = window.setInterval(tick, 60_000)
        signal.addEventListener("abort", () => { leading = false; window.clearInterval(timer); done() })
        // 接手时离本页上次检查已满一分钟就立即检查。刚打开的标签先等一分钟，不打断用户操作。
        if (Date.now() - checked >= 60_000) tick()
      })).catch(error => {
        if (signal.aborted) return
        current.abort()
        // 只有被其他标签接管时才重新排队。页面关闭时请求会立刻报错，再重试就是死循环，Safari 会卡住整个标签页。
        if (error.name === "AbortError") lead(false)
      })
    }
    const front = () => { if (attempt && !leading && document.visibilityState === "visible") lead(true) }
    document.addEventListener("visibilitychange", front)
    // 串行完成首次计数再开表。第一页写入失败并释放存活锁后，第二页必须自己计数。
    void navigator.locks.request(name + ":start", {}, () => new Promise<void>((ready, reject) => {
      void navigator.locks.request(name, { ifAvailable: true }, async lock => {
        if (lock && !controller.signal.aborted) await checkDue(account, threads, true)
        ready()
        if (controller.signal.aborted) return
        lead(document.visibilityState === "visible")
        return lock ? life : navigator.locks.request(name, () => life)
      }).catch(reject)
    })).catch(failed)
    const close = () => {
      controller.abort()
      attempt?.abort()
      document.removeEventListener("visibilitychange", front)
      window.removeEventListener("storage", changed)
    }
    const changed = () => { if (!active()) close() }
    window.addEventListener("storage", changed)
    return close
  }, [account, enabled, threads])
}
