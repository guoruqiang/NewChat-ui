import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { viewers } from "@/lib/image-progress"
import { clearChatStorage, messageChanges, syncWrites } from "@/lib/storage"
import { installLocks } from "@/test/locks"
import { forgetConfig, readConfig, readStatus, saveConfig } from "./config"
import { createVault, type Keys } from "./crypto"
import { DavError } from "./dav"
import * as engine from "./engine"
import { startSync, syncNow } from "./scheduler"
import { disable } from "./setup"

let account: string
let number = 0
let keys: Keys
let stop: (() => void) | undefined
let locks: ReturnType<typeof installLocks>
const result = { threads: [], changed: false, skipped: 0, retry: [] }
const run = () => vi.spyOn(engine, "synchronize").mockResolvedValue(result)
const changed = (id: string) => messageChanges.dispatchEvent(new CustomEvent(account, { detail: id }))
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const dirty = (spy: ReturnType<typeof run>) => spy.mock.calls.map(([, options]) => options.dirty && [...options.dirty])

beforeEach(async () => {
  keys ??= (await createVault("密码")).keys
  account = "scheduler-" + ++number
  await saveConfig(account, { kind: "webdav", drive: { url: "https://dav.example.test", user: "u", password: "p" }, vault: "v", keys })
  locks = installLocks()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true })
})
afterEach(() => {
  stop?.()
  stop = undefined
  viewers.clear()
  vi.useRealTimers()
  locks.remove()
})

test("没有设置时不同步，设置后立即同步，停用后不再同步", async () => {
  await forgetConfig(account)
  const spy = run()
  stop = startSync(account)
  changed("t1")
  await wait(120_000)
  expect(spy).not.toHaveBeenCalled()
  await saveConfig(account, { kind: "webdav", drive: { url: "https://dav.example.test", user: "u", password: "p" }, vault: "v", keys })
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
  await vi.waitFor(async () => expect((await readStatus(account))?.done).toBeGreaterThan(0))
  await forgetConfig(account)
  await wait(100)
  changed("t1")
  await wait(120_000)
  expect(spy).toHaveBeenCalledTimes(1)
})

test("打开时检查全部对话，之后只检查改过的，回答保存 30 秒后同步", async () => {
  const spy = run()
  stop = startSync(account)
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
  await wait(100)
  changed("t1")
  await wait(20_000)
  changed("t2")
  await wait(20_000)
  expect(spy).toHaveBeenCalledTimes(1)
  await wait(11_000)
  expect(dirty(spy)).toEqual([undefined, ["t1", "t2"]])
  await wait(300_000)
  expect(spy).toHaveBeenCalledTimes(2)
  let finish = () => {}
  spy.mockImplementationOnce(() => new Promise(done => { finish = () => done(result) }))
  syncNow()
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3))
  expect(dirty(spy)[2]).toBeUndefined()
  // 同步期间又导入了备份，做完这次再检查一次。
  syncNow()
  await wait(1000)
  expect(spy).toHaveBeenCalledTimes(3)
  finish()
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(4))
})

test("生成期间顺延，同步自己写入的对话不会引起下一次同步", async () => {
  const spy = run()
  stop = startSync(account)
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
  await wait(100)
  const viewer = { threadId: () => "t1", main: () => true, live: () => true }
  viewers.add(viewer)
  changed("t1")
  await wait(95_000)
  expect(spy).toHaveBeenCalledTimes(1)
  viewers.delete(viewer)
  const seen = vi.fn()
  syncWrites.addEventListener(account, event => seen((event as CustomEvent).detail))
  spy.mockImplementation(async () => {
    changed("t2")
    return { ...result, threads: ["t2"], changed: true }
  })
  await wait(31_000)
  expect(spy).toHaveBeenCalledTimes(2)
  expect(seen).toHaveBeenCalledWith(["t2"])
  await wait(300_000)
  expect(spy).toHaveBeenCalledTimes(2)
})

test("网盘限流时按要求的时间延后，账号错误时等用户处理", async () => {
  const spy = run().mockRejectedValue(new DavError("busy", { status: 429, wait: 300 }))
  stop = startSync(account)
  await vi.waitFor(async () => expect((await readStatus(account))?.failure).toEqual({ problem: "busy", status: 429 }))
  changed("t1")
  document.dispatchEvent(new Event("visibilitychange"))
  await wait(290_000)
  expect(spy).toHaveBeenCalledTimes(1)
  spy.mockRejectedValue(new DavError("account", { status: 401 }))
  await wait(15_000)
  expect(spy).toHaveBeenCalledTimes(2)
  changed("t1")
  document.dispatchEvent(new Event("visibilitychange"))
  await wait(3_600_000)
  expect(spy).toHaveBeenCalledTimes(2)
  spy.mockResolvedValue(result)
  syncNow()
  await vi.waitFor(async () => expect((await readStatus(account))?.failure).toBeUndefined())
  expect(spy).toHaveBeenCalledTimes(3)
})

test("清空本机记录时停止同步并删除网盘账号", async () => {
  let signal: AbortSignal | undefined
  const spy = run().mockImplementation((_account, options) => new Promise((_, reject) => {
    signal = options.signal
    options.signal.addEventListener("abort", () => reject(options.signal.reason))
  }))
  stop = startSync(account)
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
  await clearChatStorage(account)
  expect(signal?.aborted).toBe(true)
  expect(await readConfig(account)).toBeUndefined()
})

test("同步途中停用并删除网盘数据时，先停下同步再删，删除失败则保持开启", async () => {
  const order: string[] = []
  run().mockImplementation((_account, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { order.push("停下"); reject(signal.reason) })
  }))
  stop = startSync(account)
  await vi.waitFor(() => expect(engine.synchronize).toHaveBeenCalledTimes(1))
  let status = 500
  vi.stubGlobal("fetch", async (url: string, { method }: RequestInit) => {
    order.push(method + " " + url)
    return new Response(null, { status })
  })
  const drive = (await readConfig(account))!.drive
  await expect(disable(account, drive, true)).rejects.toMatchObject({ problem: "other", status: 500 })
  expect(order).toEqual(["停下", "DELETE https://dav.example.test/NewChat-ui/"])
  expect(await readConfig(account)).toBeDefined()
  status = 204
  await disable(account, drive, true)
  expect(await readConfig(account)).toBeUndefined()
})
