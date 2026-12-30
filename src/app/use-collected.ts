import { useEffect } from "react"
import { useAui, useRuntimeAdapters, type ThreadAssistantMessage, type ThreadRuntime } from "@assistant-ui/react"
import { getSession } from "@/lib/api/session"
import { viaBackend } from "@/lib/api/http"
import { collectedIn, isCollecting, recoveryEvents, requestScan, subscribeCollecting, viewers, type Collected, type Merged } from "@/lib/image-progress"
import { historyErrors } from "@/lib/storage"

type Repo = ReturnType<ThreadRuntime["export"]>

// 把账号层取回的内容显示到已打开的会话。只替换取回的那条回答，不动其他消息和用户正在写的草稿。
// 用 import 更新界面，不经过运行时，因此不会触发记忆、追问和定时检查。
export function useCollected(thread: ThreadRuntime, temporary: boolean) {
  const aui = useAui()
  const history = useRuntimeAdapters()?.history
  useEffect(() => {
    const session = getSession()
    if (temporary || !history || !navigator.locks || !session || !viaBackend(session)) return
    let closed = false
    let opened = false
    let running = false
    let loading = false
    // 本页显示成生成中的那条回答，与真正的运行区分开。
    let shown: { id: string; item: Collected } | undefined
    const merged = new Map<string, Merged>()
    const threadId = () => aui.threadListItem.getState().remoteId
    const last = () => thread.getState().messages.at(-1)
    const live = () => thread.getState().isRunning && last()?.id !== shown?.id
    const viewer = { threadId, live, main: () => aui.threadListItem.getState().id === aui.threads.getState().mainThreadId }
    viewers.add(viewer)

    function show(item: Collected) {
      if (shown?.item === item && last()?.status?.type === "running") return
      const repo = thread.export()
      const entry = repo.messages.find(({ message }) => message.id === item.messageId)
      const before = entry?.message as ThreadAssistantMessage | undefined
      const old = before?.content ?? []
      const message = {
        ...before, id: item.messageId, role: "assistant", createdAt: before?.createdAt ?? new Date(item.created),
        metadata: before?.metadata ?? { custom: {}, steps: [], unstable_state: null, unstable_annotations: [], unstable_data: [] },
        content: item.parts ?? (item.text ? [...old.filter(part => part.type !== "text"), { type: "text", text: item.text }] : old),
        status: { type: "running" },
      } as ThreadAssistantMessage
      shown = { id: item.messageId, item }
      put(repo, item, message)
    }

    function put(repo: Repo, { parentId, messageId }: Merged, message?: Repo["messages"][number]["message"]) {
      const rest = repo.messages.filter(item => item.message.id !== messageId)
      const index = repo.messages.findIndex(item => item.message.id === messageId)
      if (message) rest.splice(index < 0 ? rest.length : index, 0, { ...repo.messages[index], parentId, message })
      const moved = repo.headId === parentId || repo.headId === messageId
      thread.import({ ...repo, messages: rest, headId: moved ? message ? messageId : parentId : repo.headId })
    }

    async function load() {
      if (loading) return
      loading = true
      const pending = [...merged.values()]
      merged.clear()
      let saved: Repo | undefined
      try { saved = await history!.load() } catch { historyErrors.dispatchEvent(new Event("error")) }
      loading = false
      if (closed) return
      if (!saved || live()) return pending.forEach(item => merged.set(item.messageId, item))
      const stored = new Map(saved.messages.map(item => [item.message.id, item.message]))
      for (const item of pending) {
        if (shown?.id === item.messageId) shown = undefined
        const repo = thread.export()
        if (repo.messages.some(({ message }) => message.id === item.parentId)) put(repo, item, stored.get(item.messageId))
        // 本页落后于其他标签页，整体换成存储里的内容。
        else if (stored.has(item.parentId) && repo.messages.every(({ message }) => stored.has(message.id))) thread.import(saved)
      }
      sync()
    }

    function sync() {
      const id = threadId()
      if (closed || !id || thread.getState().isLoading) return
      if (live()) { running = true; return }
      if (!opened || running) { opened = true; running = false; requestScan() }
      const item = collectedIn(id)
      if (item && !merged.has(item.messageId)) {
        const { messageId, parentId } = item
        if (last()?.id === messageId || last()?.id === parentId) show(item)
      }
      if (merged.size) void load()
    }

    const onMerged = (event: Event) => {
      const detail = (event as CustomEvent<Merged>).detail
      if (detail.threadId !== threadId() || isCollecting(detail.messageId)) return
      merged.set(detail.messageId, detail)
      sync()
    }
    recoveryEvents.addEventListener("merged", onMerged)
    const stops = [thread.subscribe(sync), subscribeCollecting(sync)]
    sync()
    return () => {
      closed = true
      viewers.delete(viewer)
      recoveryEvents.removeEventListener("merged", onMerged)
      stops.forEach(stop => stop())
    }
  }, [aui, history, temporary, thread])
}
