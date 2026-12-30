import { lockNow, pinKey, watchLock } from "@/features/lock"
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react"
import { useAui, useAuiEvent, useAuiState, type ThreadRuntime } from "@assistant-ui/react"
import { authStore, isSessionExpired } from "@/features/auth/auth-store"
import { site } from "@/config/site"
import { viaBackend } from "@/lib/api/http"
import { translate } from "@/i18n"
import { useFeature } from "@/lib/chat-options"
import { isCollecting } from "@/lib/image-progress"
import { loadPart } from "@/lib/lazy"
import { historyErrors, onHistoryRemoval } from "@/lib/storage"
import { useBeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { forgetThread, onNotification, setNotificationFailed, startAttention, useInbox, viewThread } from "@/features/attention/store"
import { redactCredentials } from "@/runtime/tasks/redact"
import { userText } from "./chat-errors"

export function ChatState({ thread, onExpired, account, temporary, viewingPage, onNavigate }: {
  thread: ThreadRuntime; onExpired: (draft: string) => void; account: string; temporary: boolean; viewingPage?: boolean; onNavigate(): void
}) {
  const aui = useAui()
  const loading = useAuiState((s) => s.threads.isLoading || s.thread.isLoading)
  const lastTime = useAuiState((s) => s.thread.messages.at(-1)?.createdAt.getTime())
  const threadId = useAuiState((s) => s.threads.mainThreadId)

  const begin = useBeginThreadSwitch()
  const current = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.remoteId)
  const { list, count } = useInbox()
  const [notify] = useFeature("notify")

  useEffect(() => watchLock(account), [account])
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return
    // 同一存储的列表重载保留已挂载会话。只在别页的锁状态不同步时刷新。
    const channel = new BroadcastChannel(pinKey(account))
    channel.onmessage = ({ data: { changed, locked } }) => {
      const stale = aui.threads.getState().threadItems.some(item => changed.has(item.remoteId) && !!item.custom?.locked !== locked)
      if (!stale) return
      if (locked) lockNow()
      void aui.threads.reload().catch(() => historyErrors.dispatchEvent(new Event("error")))
    }
    return () => channel.close()
  }, [account, aui])
  useEffect(() => startAttention(account), [account])
  useEffect(() => {
    const cleanups = list.map(({ threadId }) => onHistoryRemoval(account, threadId, () => forgetThread(account, threadId)))
    return () => cleanups.forEach(remove => remove())
  }, [account, list])
  useEffect(() => {
    const view = () => viewThread(loading || temporary || viewingPage || document.visibilityState === "hidden" ? "" : current ?? threadId,
      thread.getState().messages.at(-1))
    view()
    document.addEventListener("visibilitychange", view)
    return () => document.removeEventListener("visibilitychange", view)
  }, [current, thread, threadId, temporary, viewingPage, loading])
  useEffect(() => {
    document.title = count ? "(" + count + ") " + site.name : site.name
    return () => { document.title = site.name }
  }, [count])
  useEffect(() => onNotification(({ threadId: id, state }) => {
    const session = authStore.getSession()
    if (!notify || session?.accountId !== account || !("Notification" in window) || Notification.permission !== "granted") return
    const find = () => aui.threads.getState().threadItems.find(i => i.remoteId === id && !i.custom?.locked)
    const item = find()
    if (!item) return
    const label = state === "input" ? "待你回复" : state === "failed" ? "失败" : "已完成"
    const body = redactCredentials(item.title || translate("未命名对话"), session.apiKey)
    let note: Notification
    try { note = new Notification(translate(label), { body, tag: id }) }
    catch {
      setNotificationFailed(true)
      return
    }
    setNotificationFailed(false)
    note.onclick = () => {
      if (account !== authStore.getSession()?.accountId) return
      const target = find()
      if (!target) return
      window.focus()
      onNavigate()
      begin(target.id)
      aui.threads.switchToThread(target.id, { unarchive: false })
    }
  }), [account, aui, begin, notify, onNavigate])

  // 重新打开页面时，如果还有回答或图片没取完，回到那个对话。用户已经开始操作就不切换。
  const touched = useRef(false)
  const checked = useRef(false)
  const returned = useRef<string>(undefined)
  useEffect(() => {
    const touch = () => { touched.current = true }
    const events = ["pointerdown", "keydown", "input"]
    events.forEach(name => window.addEventListener(name, touch, { once: true, capture: true }))
    return () => events.forEach(name => window.removeEventListener(name, touch, { capture: true }))
  }, [])
  const returnTo = useEffectEvent((ids: string[]) => {
    const { mainThreadId, newThreadId, threadItems } = aui.threads.getState()
    if (touched.current || temporary || viewingPage || mainThreadId !== newThreadId || !aui.composer.getState().isEmpty) return
    const items = new Map(threadItems.filter(i => i.status === "regular" && !i.custom?.locked).map(i => [i.remoteId, i.id]))
    const target = ids.map(id => items.get(id)).find(Boolean)
    if (!target) return
    returned.current = target
    begin(target)
    aui.threads.switchToThread(target, { unarchive: false })
  })
  // 切换会让输入框获得焦点。触屏上键盘会挡住取图进度，自动返回后收起。
  useEffect(() => {
    if (loading || !returned.current || returned.current !== threadId) return
    returned.current = undefined
    if (!window.matchMedia("(pointer: coarse)").matches) return
    const frame = requestAnimationFrame(() => {
      const input = document.activeElement
      if (!touched.current && input instanceof HTMLElement && input.matches("[data-chat-input]")) input.blur()
    })
    return () => cancelAnimationFrame(frame)
  }, [loading, threadId])
  const session = useSyncExternalStore(authStore.subscribe, authStore.getSession)
  const [loaded, setLoaded] = useState(false)
  if (!loading && !loaded) setLoaded(true)
  useEffect(() => {
    if (!loaded || !session || !navigator.locks || !viaBackend(session)) return
    let stop: (() => void) | undefined
    let closed = false
    // 只在打开页面时自动返回一次。查不到记录时停在新对话。
    const first = !checked.current
    checked.current = true
    void loadPart(() => import("@/lib/recovery")).then(({ startRecovery }) => {
      if (!closed) stop = startRecovery(session, first ? ids => returnTo(ids) : undefined)
    }, () => {})
    return () => { closed = true; stop?.() }
  }, [loaded, session])

  // 三个接口的 401 都走同一个过期通知。运行时卸载前优先取回用户新写的文字。
  useEffect(
    () =>
      authStore.subscribe(() => {
        if (!isSessionExpired()) return
        if (aui.threads.item("main").getState().custom?.locked) return onExpired("")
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
    // 打开页面后取回的回答，失败时在消息里重试，不把原提问放回输入框。
    let collected: string | undefined
    return thread.subscribe(() => {
      const { messages, isLoading, threadId } = thread.getState()
      const last = messages.at(-1)
      const previous = running
      running = undefined
      if (isLoading || last?.role !== "assistant") return
      if (last.status.type === "running") {
        running = { threadId, messageId: last.id }
        if (isCollecting(last.id)) collected = last.id
        return
      }
      if (previous?.threadId !== threadId || previous.messageId !== last.id ||
          last.status.type !== "incomplete" || last.status.reason !== "error" || collected === last.id) return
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
