import { AssistantRuntimeProvider, useLocalRuntime, useRemoteThreadListRuntime, type ChatModelAdapter } from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { get, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { mountThread } from "./run"
import { createChatStorage, prefixFor } from "@/lib/storage"

test("冷启动后挂载历史会话，在非主会话追加一轮，保留原分支和前台草稿", async () => {
  const storage = createChatStorage("cold")
  const { remoteId } = await storage.initialize("check")
  const key = prefixFor("cold") + "messages:" + remoteId
  const shared = { createdAt: new Date(), metadata: { custom: {} } }
  const messages = [
    { parentId: null, message: { ...shared, role: "user", id: "q", content: [{ type: "text", text: "原问题" }], attachments: [] } },
    ...["a", "b"].map(id => ({ parentId: "q", message: { ...shared, role: "assistant", id, content: [{ type: "text", text: id }] } })),
  ]
  await set(key, JSON.stringify({ headId: "a", messages }))
  const model: ChatModelAdapter = { run: vi.fn(async () => ({ content: [{ type: "text" as const, text: "后台回答" }] })) }
  const { result } = renderHook(() => useRemoteThreadListRuntime({
    adapter: storage, runtimeHook: function useThread() { return useLocalRuntime(model) },
  }))
  render(<AssistantRuntimeProvider runtime={result.current}><div /></AssistantRuntimeProvider>)
  const { threads } = result.current
  await waitFor(() => expect(threads.getState().threadIds).toHaveLength(1))
  const id = threads.getState().threadIds[0]
  expect(threads.getItemById(id).getState().isMounted).toBe(false)
  const main = threads.getState().mainThreadId
  act(() => threads.main.composer.setText("前台草稿"))
  let target: Awaited<ReturnType<typeof mountThread>>
  act(() => { void mountThread(threads, remoteId).then(thread => { target = thread }) })
  await waitFor(() => expect(target?.getState().messages.map(m => m.id)).toEqual(["q", "a"]))
  expect(threads.getState().mainThreadId).toBe(main)
  act(() => target!.append({ role: "user", content: [{ type: "text", text: "定时提问" }], runConfig: { custom: { scheduled: "s" } } }))
  await waitFor(async () => expect(await get(key)).toContain("后台回答"))
  expect(model.run).toHaveBeenCalledOnce()
  expect(model.run).toHaveBeenCalledWith(expect.objectContaining({ runConfig: { custom: { scheduled: "s" } } }))
  expect(threads.getState().mainThreadId).toBe(main)
  expect(threads.main.getState().messages).toHaveLength(0)
  expect(threads.main.composer.getState().text).toBe("前台草稿")
  const saved = JSON.parse((await get<string>(key))!)
  expect(saved.messages).toHaveLength(5)
  expect(saved.messages[3]).toMatchObject({ parentId: "a", message: { role: "user", content: [{ text: "定时提问" }] } })
  expect(saved.messages[4]).toMatchObject({ parentId: saved.messages[3].message.id, message: { role: "assistant", id: saved.headId } })
})
