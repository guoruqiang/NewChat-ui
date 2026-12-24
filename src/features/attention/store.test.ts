import { act, renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { set } from "idb-keyval"
import { login } from "@/test/chat"
import { chatStore, prefixFor } from "@/lib/storage"
import { forgetThread, markRead, onNotification, report, startAttention, useAttention, useAttentionList, viewThread } from "./store"

test("当前会话完成不记未读，待答保留到继续或停止，失败可读且不重复计数", async () => {
  const { accountId } = await login()
  const key = "new-api-chat:" + accountId + ":unread"
  const stop = startAttention(accountId)
  const { result } = renderHook(() => useAttentionList())
  act(() => {
    viewThread("current")
    report(accountId, "current", "running")
    report(accountId, "current", "done")
    report(accountId, "ask", "input")
    report(accountId, "ask", "input")
    report(accountId, "other", "running")
  })
  expect(result.current).toEqual([
    { threadId: "ask", state: "input", unread: false },
    { threadId: "other", state: "running", unread: false },
  ])
  expect(localStorage.getItem(key)).toBeNull()
  act(() => {
    report(accountId, "other", "failed")
    report(accountId, "other", "failed")
    report(accountId, "complete", "done")
  })
  expect(localStorage.getItem(key)).toBe('{"other":"failed","complete":"done"}')
  act(() => viewThread("other"))
  expect(result.current[1]).toEqual({ threadId: "other", state: "failed", unread: false })
  expect(localStorage.getItem(key)).toBe('{"complete":"done"}')
  act(() => markRead(accountId))
  expect(result.current.map(item => item.state)).toEqual(["input", "failed"])
  expect(localStorage.getItem(key)).toBeNull()
  act(() => {
    report(accountId, "ask", "running")
    report(accountId, "ask")
    report(accountId, "other", "running")
    report(accountId, "other", "done")
  })
  expect(result.current).toEqual([])
  act(stop)
})

test("只恢复当前账号的未读编号，迟到的旧账号事件和已读操作不影响新账号", async () => {
  const first = (await login("sk-first")).accountId
  const stop = startAttention(first)
  report(first, "one", "done")
  report(first, "two", "running")
  report(first, "three", "input")
  stop()
  const second = (await login("sk-second")).accountId
  const switchBack = startAttention(second)
  const { result } = renderHook(() => useAttentionList())
  expect(result.current).toEqual([])
  act(() => {
    report(second, "new", "done")
    report(first, "late", "failed")
    markRead(first)
  })
  expect(result.current).toEqual([{ threadId: "new", state: "done", unread: true }])
  act(switchBack)
  expect(result.current).toEqual([])
  await login("sk-first")
  let finish!: () => void
  act(() => { finish = startAttention(first) })
  expect(result.current).toEqual([{ threadId: "one", state: "done", unread: true }])
  act(() => markRead(first, "one"))
  expect(localStorage.getItem("new-api-chat:" + first + ":unread")).toBeNull()
  expect(localStorage.getItem("new-api-chat:" + second + ":unread")).toBe('{"new":"done"}')
  act(finish)
})

test("隐藏时每次状态变化仅通知一次，回到对话清除未读，主动停止不通知", async () => {
  const { accountId } = await login()
  const stop = startAttention(accountId)
  const { result } = renderHook(() => useAttention("task"))
  const events: string[] = []
  const unsubscribe = onNotification(({ state }) => events.push(state))
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
  act(() => {
    viewThread("task")
    report(accountId, "task", "input")
    report(accountId, "task", "running")
    visibility.mockReturnValue("hidden")
    viewThread("")
    for (const state of ["input", "input", "running", "failed", "failed", "running", "done", "done"] as const) {
      report(accountId, "task", state)
    }
    report(accountId, "stopped", "running")
    report(accountId, "stopped")
  })
  expect(result.current?.unread).toBe(true)
  expect(events).toEqual(["input", "failed", "done"])
  act(() => {
    visibility.mockReturnValue("visible")
    viewThread("task")
  })
  expect(result.current).toBeUndefined()
  unsubscribe()
  act(stop)
})

test("损坏的本机记录不妨碍新提醒，重复和非字符串编号不会进入列表", async () => {
  const { accountId } = await login()
  const key = "new-api-chat:" + accountId + ":unread"
  localStorage.setItem(key, "{")
  startAttention(accountId)()
  expect(localStorage.getItem(key)).toBeNull()
  localStorage.setItem(key, '["one","one",null,"",5]')
  const stop = startAttention(accountId)
  const { result } = renderHook(() => useAttentionList())
  expect(result.current).toEqual([{ threadId: "one", state: "done", unread: true }])
  act(() => report(accountId, "two", "done"))
  expect(localStorage.getItem(key)).toBe('{"one":"done","two":"done"}')
  act(stop)
})

test("排队时保留上一轮结果，取消后还原未读，重开时失败仍是失败", async () => {
  const { accountId } = await login()
  const key = "new-api-chat:" + accountId + ":unread"
  const stop = startAttention(accountId)
  const { result } = renderHook(() => useAttention("queue"))
  act(() => {
    report(accountId, "queue", "failed")
    report(accountId, "queue", "running")
  })
  expect(result.current).toEqual({ threadId: "queue", state: "running", unread: true })
  expect(localStorage.getItem(key)).toBe('{"queue":"failed"}')
  act(() => report(accountId, "queue", "input"))
  expect(result.current?.unread).toBe(true)
  act(() => report(accountId, "queue"))
  expect(result.current).toEqual({ threadId: "queue", state: "failed", unread: true })
  act(stop)
  let finish!: () => void
  act(() => { finish = startAttention(accountId) })
  expect(result.current).toEqual({ threadId: "queue", state: "failed", unread: true })
  act(() => {
    report(accountId, "queue", "running")
    markRead(accountId)
    report(accountId, "queue")
  })
  expect(result.current).toBeUndefined()
  expect(localStorage.getItem(key)).toBeNull()
  act(finish)
})

test("写入、删除和已读只更新对应编号，保留其他标签页新增的记录，不写回已读项", async () => {
  const { accountId } = await login()
  const key = "new-api-chat:" + accountId + ":unread"
  const stop = startAttention(accountId)
  report(accountId, "one", "done")
  localStorage.setItem(key, '{"second":"failed","bad":"running"}')
  report(accountId, "three", "done")
  expect(localStorage.getItem(key)).toBe('{"second":"failed","three":"done"}')
  report(accountId, "four", "failed")
  forgetThread(accountId, "three")
  expect(localStorage.getItem(key)).toBe('{"second":"failed","four":"failed"}')
  markRead(accountId, "four")
  expect(localStorage.getItem(key)).toBe('{"second":"failed"}')
  viewThread("second")
  expect(localStorage.getItem(key)).toBeNull()
  stop()
})

test("新回答没能写入本机时，仍显示旧内容的页面不清除未读，看到这条回答后才清除", async () => {
  const { accountId } = await login()
  const key = prefixFor(accountId) + "messages:t"
  const message = (id: string, phase?: string) => ({ id, content: phase ? [{ type: "data", name: "task", data: { phase } }] : [] }) as never
  await set(key, JSON.stringify({ headId: "old", messages: [{ message: message("old") }] }), chatStore)
  const stop = startAttention(accountId)
  const { result } = renderHook(() => useAttention("t"))
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  act(() => report(accountId, "t", "done", "new"))
  viewThread("t", message("old"))
  await settle()
  expect(result.current?.unread).toBe(true)
  viewThread("t", message("new", "interrupted"))
  await settle()
  expect(result.current?.unread).toBe(true)
  await set(key, JSON.stringify({ headId: "new", messages: [{ message: message("new", "completed") }] }), chatStore)
  viewThread("t", message("new", "completed"))
  await settle()
  expect(result.current).toBeUndefined()
  expect(localStorage.getItem(prefixFor(accountId) + "unread-answers")).toBeNull()
  act(stop)
})
