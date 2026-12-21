import { useEffect, useRef, useState } from "react"
import { useAuiEvent, useAuiState } from "@assistant-ui/react"
import { composerResets } from "@/components/assistant-ui/elements/thread-switch"
import { getSession } from "@/lib/api/session"
import { onHistoryRemoval } from "@/lib/storage"
import { useTaskMode } from "@/lib/chat-options"
import type { Directory, Folder } from "./folder"

export function useFolder() {
  const { selected, running } = useTaskMode()
  const thread = useAuiState(s => s.threads.mainThreadId)
  const remote = useAuiState(s => s.threads.threadItems.find(item => item.id === s.threads.mainThreadId)?.remoteId)
  const session = getSession()
  const enabled = !!session && selected === "code"
  const [review, setReview] = useState(false)
  const [choice, setChoice] = useState<{ folder: Folder; thread: string; session: typeof session; signal: AbortSignal }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const pending = useRef<AbortController>(undefined)
  function clear() {
    pending.current?.abort()
    setChoice(undefined)
    setError(undefined)
    setBusy(false)
    setReview(false)
  }
  useEffect(() => {
    composerResets.addEventListener("reset", clear)
    return () => {
      composerResets.removeEventListener("reset", clear)
      clear()
    }
  }, [thread, session, enabled])
  useEffect(() => {
    if (enabled) return onHistoryRemoval(session.accountId, remote, clear)
  }, [enabled, session, remote])
  useAuiEvent("composer.send", ({ messageId }) => { if (!messageId) clear() })
  function open() {
    clear()
    const controller = new AbortController()
    pending.current = controller
    const active = () => !controller.signal.aborted && session === getSession()
    const failed = (error: unknown) => {
      if (!active()) return
      setBusy(false)
      setError(error instanceof DOMException && error.name === "AbortError" ? "已取消打开文件夹。"
        : error instanceof Error && error.message === "无法读取 .gitignore，已停止打开文件夹。" ? error.message : "无法打开文件夹，请检查读取权限。")
    }
    async function read(source: Directory | File[]) {
      if (!active()) return
      const { readFolder } = await import("./folder")
      const result = await readFolder(source, controller.signal)
      if (!active()) return
      setBusy(false)
      setChoice({ folder: result, thread, session, signal: controller.signal })
    }
    setBusy(true)
    if (window.showDirectoryPicker) {
      window.showDirectoryPicker({ mode: "readwrite" }).then(read).catch(failed)
    } else {
      const input = document.createElement("input")
      input.type = "file"
      input.webkitdirectory = true
      input.oncancel = () => failed(new DOMException("", "AbortError"))
      input.onchange = () => read(Array.from(input.files!)).catch(failed)
      input.click()
    }
  }

  const selectedFolder = enabled && choice?.thread === thread && choice.session === session ? choice : undefined
  return { enabled, running, busy, error, open, folder: selectedFolder?.folder, signal: selectedFolder?.signal, clear,
    review: () => setReview(true), reviewing: review, closeReview: () => setReview(false) }
}
