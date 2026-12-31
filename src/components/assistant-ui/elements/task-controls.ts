import { useAuiState, type useAui } from "@assistant-ui/react"
import { getSession } from "@/lib/api/session"
import { useReplyCollecting } from "@/lib/image-progress"
import { activeTask } from "@/runtime/tasks/active"
import type { TaskState } from "@/runtime/tasks/state"

export function useRunningTask() {
  const collecting = useReplyCollecting(useAuiState(s => s.thread.messages.at(-1)?.id))
  const task = useAuiState(s => {
    const message = s.thread.messages.at(-1)
    // 取消后的最后一次保存结束前，输入框仍处于运行中。
    if (!s.thread.isRunning || message?.role !== "assistant") return
    const part = message.content.find(p => p.type === "data" && p.name === "task")
    if (part?.type === "data") return part.data as TaskState
  })
  // 取回时任务没有在本页运行，停止和发送与普通回答相同。
  return collecting ? undefined : task
}

export function stopCurrentTask(aui: ReturnType<typeof useAui>, id: string) {
  const live = activeTask(id, getSession())
  if (!live) return
  // 消息区的 aui.composer 是编辑器。停止按钮无论在消息还是输入框都必须清空主队列。
  const composer = aui.thread.composer()
  for (const item of composer.getState().queue) composer.queueItem({ id: item.id }).remove()
  live.stop()
}
