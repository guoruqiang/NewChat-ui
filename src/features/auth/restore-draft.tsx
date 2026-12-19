import { useEffect, useRef } from "react"
import { useAui, useAuiState } from "@assistant-ui/react"
import { authStore } from "./auth-store"

// 只在登录后挂载的 AssistantRuntimeProvider 内使用。恢复草稿，不自动发送。
export function RestoreDraft() {
  const aui = useAui()
  const loading = useAuiState((state) => state.threads.isLoading || state.thread.isLoading)
  const restored = useRef(false)
  useEffect(() => {
    if (loading || restored.current) return
    restored.current = true
    const draft = authStore.takeDraft()
    if (draft && aui.composer.getState().isEmpty) aui.composer.setText(draft)
  }, [aui, loading])
  return null
}
