import { useEffect } from "react"
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react"
import { authStore, isSessionExpired } from "@/features/auth/auth-store"
import { userText } from "./chat-errors"

export function ChatState({ onExpired }: { onExpired: (draft: string) => void }) {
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

  useAuiEvent("thread.runEnd", () => {
    const messages = aui.thread.getState().messages
    const last = messages.at(-1)
    if (last?.role !== "assistant" || last.status.type !== "incomplete" || last.status.reason !== "error")
      return
    const text = userText(messages)
    if (text && aui.composer.getState().isEmpty) {
      aui.composer.setText(text)
      const { custom } = aui.composer.getState().runConfig
      aui.composer.setRunConfig({ custom: { ...custom, restoredMessage: last.id } })
    }
  })
  // 用户手动重新输入相同的文字时，不能把之前的附件也重发出去。
  useAuiEvent("composer.textChange", ({ messageId, threadId, origin }) => {
    if (messageId || origin === "external" || threadId !== aui.threads.getState().mainThreadId) return
    const { restoredMessage, ...custom } = aui.composer.getState().runConfig.custom ?? {}
    if (restoredMessage) aui.composer.setRunConfig({ custom })
  })
  return null
}
