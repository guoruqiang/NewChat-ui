import { renderHook } from "@testing-library/react"
import { set } from "idb-keyval"
import { afterEach, expect, test, vi } from "vitest"
import type { ThreadListRuntime } from "@assistant-ui/react"
import { authStore } from "@/features/auth/auth-store"
import { replyKey } from "@/lib/reply-jobs"
import { chatStore, createChatStorage, historyErrors, prefixFor } from "@/lib/storage"
import { login } from "@/test/chat"
import { installLocks } from "@/test/locks"
import { checkDue, histories, nextTime, parseSchedules, readSchedules, saveSchedules, useScheduleRunner, type Schedule } from "./runner"
import { runCheck } from "./run"

const start = new Date(2026, 4, 20, 8, 30).getTime()
const sample: Schedule = {
  id: "a", threadId: "original", prompt: "检查", every: 15, model: "gpt-6", effort: "medium",
  paused: false, missed: 0, lastRun: start,
}
const daily: Schedule = { ...sample, id: "b", every: undefined, at: "09:00" }
afterEach(() => vi.useRealTimers())

test("每日使用本地时间，间隔从上次运行起算，拒绝不完整、低于 15 分钟和带密钥的本机记录", () => {
  expect(nextTime(daily)).toBe(new Date(2026, 4, 20, 9).getTime())
  expect(nextTime(daily, nextTime(daily))).toBe(new Date(2026, 4, 21, 9).getTime())
  expect(nextTime(sample)).toBe(start + 15 * 60_000)
  const invalid = [{ every: 14 }, { every: "30" }, { every: 15.2 }, { lastRun: -1 }, { missed: -1 },
    { paused: 0 }, { model: "" }, { prompt: "   " }, { prompt: "Bearer token" }, { id: "sk-secret" }, { effort: "auto" },
    { at: "09:00" }, { every: undefined, at: "24:00" }, { every: undefined, at: "12:60" }]
  expect(parseSchedules(JSON.stringify([null, ...invalid.map(x => ({ ...sample, ...x })), sample]))).toEqual([sample])
  expect(parseSchedules("坏数据")).toEqual([])
})

test("重新打开只记录错过的间隔和每日次数，不补跑，不重复计数，不累计暂停时间", async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 4, 22, 8, 59))
  const paused = { ...sample, id: "c", paused: true }
  saveSchedules("one", [sample, daily, paused])
  const threads = {} as ThreadListRuntime
  await checkDue("one", threads, true)
  await checkDue("one", threads, true)
  expect(readSchedules("one").map(s => s.missed)).toEqual([193, 2, 0])
  expect(readSchedules("one")[2]).toEqual(paused)
  expect(readSchedules("two")).toEqual([])
  expect(nextTime(readSchedules("one")[0])).toBe(new Date(2026, 4, 22, 9).getTime())
  expect(nextTime(readSchedules("one")[1])).toBe(new Date(2026, 4, 22, 9).getTime())
})

test("单分钟时钟在忙时顺延，两标签争锁且旧快照重入也只追加一次，暂停后停止", async () => {
  const { accountId } = await login("sk-busy")
  const storage = createChatStorage(accountId)
  await storage.initialize(sample.threadId)
  await storage.updateCustom!(sample.threadId, { mode: "work", pinned: 100 })
  saveSchedules(accountId, [sample])
  let busy = true
  const append = vi.fn()
  const updateCustom = vi.fn()
  histories.set("one", { load: async () => ({ messages: [{ message: { id: "latest", content: [] } }] }) } as never)
  const target = {
    getState: () => ({ threadId: "one", isRunning: busy, messages: [{ id: "latest", content: [] }], metadata: { custom: { mode: "code" } } }),
    unstable_on: (_event: string, end: () => void) => { queueMicrotask(end); return () => {} },
    append,
  }
  const threads = {
    getState: () => ({ threadItems: { one: { id: "one", remoteId: sample.threadId } } }),
    getItemById: () => ({ getState: () => ({ isMounted: true }), updateCustom }),
    getById: () => target,
  } as unknown as ThreadListRuntime
  const { locks, remove } = installLocks()
  const pending: Promise<unknown>[] = []
  const real = locks.request
  const request = vi.spyOn(locks, "request").mockImplementation((name, ...rest) => {
    const operation = real(name, ...rest)
    if (name.startsWith("schedule:") || name.startsWith("schedule-thread:")) pending.push(operation)
    return operation
  })
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(start)
  const left = renderHook(() => useScheduleRunner(accountId, threads))
  const right = renderHook(() => useScheduleRunner(accountId, threads))
  await vi.advanceTimersByTimeAsync(14 * 60_000)
  const attempts = () => request.mock.calls.map(c => c[0]).filter(id => id.startsWith("schedule:"))
  expect(attempts()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(60_000)
  await Promise.all(pending)
  // 两个标签都开着，只有后打开的这个在计时。
  expect(attempts()).toEqual(["schedule:a"])
  expect(append).not.toHaveBeenCalled()
  busy = false
  await vi.advanceTimersByTimeAsync(60_000)
  await Promise.all(pending)
  expect(await runCheck(accountId, threads, sample)).toBe(false)
  expect(updateCustom).toHaveBeenCalledWith({ mode: "work", pinned: 100 })
  expect(append).toHaveBeenCalledExactlyOnceWith({
    role: "user", content: [{ type: "text", text: "检查" }],
    runConfig: { custom: { scheduled: "a", model: "gpt-6", effort: "medium", mode: "work" } },
  })
  expect(JSON.parse(localStorage.getItem(prefixFor(accountId) + "schedules")!)[0].lastRun).toBe(Date.now())
  saveSchedules(accountId, [{ ...sample, paused: true }])
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  await Promise.all(pending)
  expect(append).toHaveBeenCalledOnce()
  histories.delete("one")
  left.unmount()
  right.unmount()
  expect(vi.getTimerCount()).toBe(0)
  remove()
})

test("计时的标签关闭后由排队的标签接手，切到前台的标签直接接管，期间只有一个计时器", async () => {
  const { accountId } = await login("sk-lead")
  saveSchedules(accountId, [{ ...sample, paused: true }])
  const { remove } = installLocks()
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(start)
  const threads = {} as ThreadListRuntime
  const left = renderHook(() => useScheduleRunner(accountId, threads))
  const right = renderHook(() => useScheduleRunner(accountId, threads))
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  right.unmount()
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  const third = renderHook(() => useScheduleRunner(accountId, threads))
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  // 相当于切回第一个标签。
  document.dispatchEvent(new Event("visibilitychange"))
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  left.unmount()
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  third.unmount()
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))
  remove()
})

test("页面关闭时锁请求立刻报错也不反复重试，回到前台后重新计时", async () => {
  const { accountId } = await login("sk-unload")
  saveSchedules(accountId, [{ ...sample, paused: true }])
  const { locks, remove } = installLocks()
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(start)
  const { unmount } = renderHook(() => useScheduleRunner(accountId, {} as ThreadListRuntime))
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  const { request } = locks
  let refused = 0
  // 出错时在第 20 次停下，避免测试本身卡死。
  locks.request = () => ++refused < 20 ? Promise.reject(new DOMException("页面已关闭", "InvalidStateError")) : new Promise(() => {})
  await Promise.all([request("schedule-open:" + accountId + ":timer", { steal: true }, () => {}), vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))])
  await new Promise(done => setTimeout(done, 20))
  expect(refused).toBe(1)
  locks.request = request
  document.dispatchEvent(new Event("visibilitychange"))
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  unmount()
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))
  remove()
})

test("上一条回答还没取回时，到期的检查顺延", async () => {
  const session = await login("sk-pending")
  const storage = createChatStorage(session.accountId)
  await storage.initialize(sample.threadId)
  saveSchedules(session.accountId, [sample])
  const { remove } = installLocks()
  const job = { id: crypto.randomUUID(), created: Date.now(), threadId: sample.threadId, parentId: "q", messageId: "m",
    keyId: session.keyId ?? session.accountId, model: "gpt-6", protocol: "chat" as const }
  await set(replyKey(session.accountId, job), job, chatStore)
  const getState = vi.fn(() => ({ threadItems: {} }))
  expect(await runCheck(session.accountId, { getState } as unknown as ThreadListRuntime, sample)).toBe(false)
  // 还没去挂载会话就已顺延，计划保持原样。
  expect(getState).not.toHaveBeenCalled()
  expect(readSchedules(session.accountId)).toEqual([sample])
  remove()
})

test("损坏的本机记录不能被启动、保存和删除流程覆盖", async () => {
  const key = prefixFor("corrupt") + "schedules"
  for (const invalid of ["坏数据", JSON.stringify([sample, { ...sample, every: 1 }])]) {
    localStorage.setItem(key, invalid)
    expect(() => readSchedules("corrupt")).toThrow()
    await expect(checkDue("corrupt", {} as ThreadListRuntime, true)).rejects.toThrow()
    expect(localStorage.getItem(key)).toBe(invalid)
  }
})

test("启动累计错过次数写入失败，提示并停表，存储恢复后也不追发旧检查", async () => {
  const { accountId } = await login()
  saveSchedules(accountId, [sample])
  vi.useFakeTimers()
  vi.setSystemTime(start + 16 * 60_000)
  const request = vi.fn((_id: string, _options: object, run: (lock: object) => unknown) => Promise.resolve(run({})))
  vi.stubGlobal("navigator", { locks: { request } })
  const failure = vi.fn()
  historyErrors.addEventListener("error", failure, { once: true })
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError") })
  const view = renderHook(() => useScheduleRunner(accountId, {} as ThreadListRuntime))
  await vi.advanceTimersByTimeAsync(45 * 60_000)
  expect(failure).toHaveBeenCalledOnce()
  expect(request.mock.calls.map(c => c[0])).toEqual(["schedule-open:" + accountId + ":start", "schedule-open:" + accountId])
  expect(readSchedules(accountId)).toEqual([sample])
  view.unmount()
})

test("同账号换密钥后其他标签存储变更不会误停或凭空累计错过次数", async () => {
  const { accountId } = await login("sk-first")
  saveSchedules(accountId, [sample])
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const request = vi.fn((name: string, _options: object, run: (lock: object | null) => unknown) =>
    Promise.resolve(run(name.startsWith("schedule-open:") ? {} : null)))
  vi.stubGlobal("navigator", { locks: { request } })
  const threads = {} as ThreadListRuntime
  const view = renderHook(() => useScheduleRunner(accountId, threads))
  await vi.advanceTimersByTimeAsync(14 * 60_000)
  const next = await login("sk-second")
  vi.spyOn(authStore, "getSession").mockReturnValue({ ...next, accountId, keyId: next.accountId })
  view.rerender()
  window.dispatchEvent(new StorageEvent("storage", { key: "other" }))
  await vi.advanceTimersByTimeAsync(60_000)
  const open = "schedule-open:" + accountId
  expect(request.mock.calls.map(c => c[0])).toEqual([open + ":start", open, open + ":timer", "schedule:a"])
  expect(readSchedules(accountId)).toEqual([sample])
  view.unmount()
})

test.each(["锁定", "移出项目", "完成检查点"])("挂载过程中另一页%s，定时提问只采用最新资料与正文", async change => {
  const { accountId } = await login()
  const storage = createChatStorage(accountId)
  await storage.initialize(sample.threadId)
  const custom = { projectId: "old", mode: "work" }
  await storage.updateCustom!(sample.threadId, custom)
  saveSchedules(accountId, [sample])
  const latest = change === "锁定" ? { locked: true } : change === "移出项目" ? { pinned: 11 } : custom
  const updateCustom = vi.fn()
  const append = vi.fn()
  const imported = vi.fn()
  const answer = { id: "head", content: [{ type: "text", text: "最终内容" }] }
  histories.set("scheduled", { load: async () => {
    await storage.updateCustom!(sample.threadId, latest)
    return { headId: "head", messages: [{ message: answer }] }
  } } as never)
  const thread = {
    getState: () => ({ threadId: "scheduled", metadata: { custom },
      messages: [change === "完成检查点" ? { id: "head", content: [{ type: "text", text: "中间状态" }] } : answer] }),
    unstable_on: (_event: string, done: () => void) => { queueMicrotask(done); return () => {} },
    import: imported, append,
  }
  const threads = {
    getState: () => ({ threadItems: { scheduled: { id: "scheduled", remoteId: sample.threadId } } }),
    getItemById: () => ({ getState: () => ({ isMounted: true }), updateCustom }),
    getById: () => thread,
  } as unknown as ThreadListRuntime
  vi.stubGlobal("navigator", { locks: { request: (_: string, _options: object, run: (lock: object) => unknown) => Promise.resolve(run({})) } })
  try {
    expect(await runCheck(accountId, threads, sample, true)).toBe(change !== "锁定")
    expect(append).toHaveBeenCalledTimes(change === "锁定" ? 0 : 1)
    if (change === "移出项目") expect(updateCustom).toHaveBeenCalledExactlyOnceWith(latest)
    if (change === "完成检查点") expect(imported).toHaveBeenCalledExactlyOnceWith({ headId: "head", messages: [{ message: answer }] })
  } finally { histories.delete("scheduled") }
})

test("两页同时启动，先占锁的页面未能保存错过次数，后页仍不补发", async () => {
  const { accountId } = await login()
  saveSchedules(accountId, [sample])
  vi.useFakeTimers()
  vi.setSystemTime(start + 16 * 60_000)
  const held = new Set<string>()
  const checks: string[] = []
  const pending = new Map<string, Promise<unknown>>()
  const request = vi.fn((name: string, options: { ifAvailable?: boolean } | ((lock: object) => unknown), run: (lock: object | null) => unknown) => {
    if (name.startsWith("schedule:")) { checks.push(name); return Promise.resolve() }
    if (typeof options !== "function" && options.ifAvailable && held.has(name)) return Promise.resolve(run(null))
    const before = pending.get(name) ?? Promise.resolve()
    held.add(name)
    const next = before.then(() => typeof options === "function" ? options({}) : run({})).finally(() => held.delete(name))
    pending.set(name, next.then(() => pending.delete(name), () => pending.delete(name)))
    return next
  })
  vi.stubGlobal("navigator", { locks: { request } })
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError") })
  const threads = {} as ThreadListRuntime
  const views = [renderHook(() => useScheduleRunner(accountId, threads)), renderHook(() => useScheduleRunner(accountId, threads))]
  await vi.advanceTimersByTimeAsync(60_000)
  expect(checks).toEqual([])
  expect(readSchedules(accountId)[0].missed).toBe(1)
  views.forEach(view => view.unmount())
})
