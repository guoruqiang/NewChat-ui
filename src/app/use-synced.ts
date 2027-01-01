import { useEffect, useRef } from "react"
import { useAui, useAuiEvent, useRuntimeAdapters, type ThreadRuntime } from "@assistant-ui/react"
import { site } from "@/config/site"
import { getAccountId } from "@/lib/api/session"
import { loadPart } from "@/lib/lazy"
import { historyErrors, syncWrites } from "@/lib/storage"

type Repo = ReturnType<ThreadRuntime["export"]>

/** 存储里的内容加上页面里还没保存的消息。页面停在旧的末尾时跟到新的末尾，停在别的分支时不动。 */
export function joinSaved(saved: Repo, page: Repo): Repo {
  const ids = new Set(saved.messages.map(item => item.message.id))
  const messages = [...saved.messages, ...page.messages.filter(item => !ids.has(item.message.id))]
  const parents = new Map(messages.map(item => [item.message.id, item.parentId]))
  let at = saved.headId ?? saved.messages.at(-1)?.message.id ?? null
  const headId = at
  while (at && at !== page.headId) at = parents.get(at) ?? null
  return { ...saved, messages, headId: at || !page.headId ? headId : page.headId }
}

// 同步把别的设备的消息写进本机后，更新已打开的会话。生成结束前不动，草稿保留。
export function useSynced(thread: ThreadRuntime, temporary: boolean) {
  const aui = useAui()
  const history = useRuntimeAdapters()?.history
  useEffect(() => {
    const account = getAccountId()
    if (!site.sync || temporary || !history || !account) return
    let closed = false
    let stale = false
    let loading = false
    async function refresh() {
      if (!stale || loading) return
      const { isLoading, isRunning } = thread.getState()
      if (isLoading || isRunning) return
      stale = false
      loading = true
      try {
        const saved = await history!.load()
        if (closed) return
        if (thread.getState().isRunning) stale = true
        else if (saved?.messages.length) thread.import(joinSaved(saved, thread.export()))
      } catch { historyErrors.dispatchEvent(new Event("error")) } finally { loading = false }
      void refresh()
    }
    const written = (event: Event) => {
      const id = aui.threadListItem.getState().remoteId
      if (!id || !(event as CustomEvent<string[]>).detail.includes(id)) return
      stale = true
      void refresh()
    }
    syncWrites.addEventListener(account, written)
    const stop = thread.subscribe(() => void refresh())
    return () => {
      closed = true
      stop()
      syncWrites.removeEventListener(account, written)
    }
  }, [aui, history, temporary, thread])
}

// 刷新侧栏，并在登录期间按需加载自动同步。
export function useSyncedList(account: string, ready: boolean) {
  const aui = useAui()
  // 正在看的对话已在另一台设备上删除时转到新对话，没发出的内容一起带过去。
  const draft = useRef<{ text: string; files: File[] }>(undefined)
  useAuiEvent("threads.selectionChanged", () => {
    const moved = draft.current
    draft.current = undefined
    if (!moved || !aui.composer.getState().isEmpty) return
    if (moved.text) aui.composer.setText(moved.text)
    for (const file of moved.files) void aui.composer.addAttachment(file)
  })
  useEffect(() => {
    if (!site.sync) return
    const written = async (event: Event) => {
      const changed = (event as CustomEvent<string[]>).detail
      try { await aui.threads.reload() } catch { return historyErrors.dispatchEvent(new Event("error")) }
      const { mainThreadId, newThreadId, threadIds, archivedThreadIds } = aui.threads.getState()
      const { remoteId } = aui.threadListItem.getState()
      if (mainThreadId === newThreadId || !remoteId || !changed.includes(remoteId) ||
        [...threadIds, ...archivedThreadIds].some(id => aui.threads.item({ id }).getState().remoteId === remoteId)) return
      const { text, attachments } = aui.composer.getState()
      draft.current = { text, files: attachments.flatMap(item => item.file ?? []) }
      aui.threads.switchToNewThread()
    }
    syncWrites.addEventListener(account, written)
    return () => syncWrites.removeEventListener(account, written)
  }, [account, aui])
  useEffect(() => {
    if (!site.sync || !ready) return
    let stop: (() => void) | undefined
    let closed = false
    void loadPart(() => import("@/features/sync/scheduler")).then(({ startSync, syncSupported }) => {
      if (!closed && syncSupported()) stop = startSync(account)
    }, () => {})
    return () => { closed = true; stop?.() }
  }, [account, ready])
}
