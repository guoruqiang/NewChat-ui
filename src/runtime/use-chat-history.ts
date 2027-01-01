import { useAui, useAuiState } from "@assistant-ui/react"
import { useExportMarkdown } from "@/features/export/use-export-markdown"
import { getAccountId, signOut } from "@/lib/api/session"
import { clearChatStorage } from "@/lib/storage"
import { refreshProjects, useProjects } from "@/lib/projects"

export function useChatHistory(accountId: string) {
  const aui = useAui()
  const markdown = useExportMarkdown()
  const { projects } = useProjects()
  const busy = useAuiState((s) => s.threads.isLoading || s.thread.isRunning ||
    s.threads.threadItems.some((item) => item.isRunning))

  async function confirm(action: "clear" | "logout", removeHistory: boolean) {
    if (getAccountId() !== accountId) return
    if (removeHistory) {
      // 先让运行时停用旧会话并处理排队的写入，再清理当前账号的残留记录。
      const state = aui.threads.getState()
      if (busy || state.isLoading || state.loadError) throw new Error("会话尚未就绪")
      // 先停用同步。否则逐个删除会被当成用户删除，其他设备上的对话也会一起删掉。
      await (await import("@/features/sync/config")).forgetConfig(accountId)
      for (const id of [...state.threadIds, ...state.archivedThreadIds]) {
        await aui.threads.item({ id }).delete()
      }
    }
    if (action === "logout") {
      if (getAccountId() === accountId) await signOut(removeHistory)
    } else {
      await clearChatStorage(accountId)
      refreshProjects(accountId)
    }
  }
  const hasThreads = useAuiState(s => !!(s.threads.threadIds.length || s.threads.archivedThreadIds.length))
  return { ...markdown, busy, hasThreads: hasThreads || projects.length > 0, confirm, reload: () => aui.threads.reload() }
}
