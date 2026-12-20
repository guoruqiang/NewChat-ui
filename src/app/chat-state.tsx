import { useEffect } from "react"
import { useAui, useAuiEvent, useAuiState, type ThreadRuntime } from "@assistant-ui/react"
import { authStore, isSessionExpired } from "@/features/auth/auth-store"
import { userText } from "./chat-errors"

export function ChatState({ thread, onExpired }: { thread: ThreadRuntime; onExpired: (draft: string) => void }) {
  const aui = useAui()
  const loading = useAuiState((s) => s.threads.isLoading || s.thread.isLoading)
  const lastTime = useAuiState((s) => s.thread.messages.at(-1)?.createdAt.getTime())
  const threadId = useAuiState((s) => s.threads.mainThreadId)

  // 三个接口的 401 都走同一个过期通知。运行时卸载前优先取回用户新写的文字。
  useEffect(
    () =>
      authStore.subscribe(() => {
        if (!isSessionExpired()) return
        const { messages, isRunning } = aui.thread.getState()
        const draft = aui.composer.getState().text
        // 快速失败时，最后一条已是提问，运行状态可能还没刷新。
        const pending = isRunning || messages.at(-1)?.role === "user"
        onExpired(draft || (pending ? userText(messages) : ""))
      }),
    [aui, onExpired],
  )

  // 本机适配器支持自定义元数据，默认不写 lastMessageAt。
  useEffect(() => {
    if (loading || !lastTime) return
    const item = aui.threads.item({ id: threadId })
    const { custom } = item.getState()
    if (custom?.lastMessageAt !== lastTime) item.updateCustom({ ...custom, lastMessageAt: lastTime })
  }, [aui, lastTime, loading, threadId])

  // runEnd 要等历史写完，错误提示却已可见。直接订阅主会话，避免快速失败时中间状态被合并。
  useEffect(() => {
    let running: { threadId: string; messageId: string } | undefined
    return thread.subscribe(() => {
      const { messages, isLoading, threadId } = thread.getState()
      const last = messages.at(-1)
      const previous = running
      running = undefined
      if (isLoading || last?.role !== "assistant") return
      if (last.status.type === "running") {
        running = { threadId, messageId: last.id }
        return
      }
      if (previous?.threadId !== threadId || previous.messageId !== last.id ||
          last.status.type !== "incomplete" || last.status.reason !== "error") return
      if (last.content.some(p => p.type === "data" && p.name === "task" &&
          (p.data as { phase?: string })?.phase === "interrupted")) return
      const text = userText(messages)
      const draft = thread.composer.getState()
      if (!text || draft.text || !draft.isEmpty) return
      thread.composer.setText(text)
      thread.composer.setRunConfig({ custom: { ...draft.runConfig.custom, restoredMessage: last.id } })
    })
  }, [thread])
  // 用户手动重新输入相同的文字时，不能把之前的附件也重发出去。
  useAuiEvent("composer.textChange", ({ messageId, threadId, origin }) => {
    if (messageId || origin === "external" || threadId !== aui.threads.getState().mainThreadId) return
    const { restoredMessage, ...custom } = aui.composer.getState().runConfig.custom ?? {}
    if (restoredMessage) aui.composer.setRunConfig({ custom })
  })
  return null
}
