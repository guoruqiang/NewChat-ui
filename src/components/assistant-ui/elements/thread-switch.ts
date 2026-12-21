import { PageContext } from "@/features/pages/context"
import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from "react"
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react"
import { sameDraft } from "@/runtime/context"

export type BeginThreadSwitch = (target: string | null, project?: string | null) => void
export const ThreadSwitchContext = createContext<RefObject<BeginThreadSwitch | null> | null>(null)
// 已在新对话时再点「新对话」只清空输入框，不切换会话，附件提示要靠这个事件清除。
export const composerResets = new EventTarget()

export function useBeginThreadSwitch(): BeginThreadSwitch {
  const beginRef = useContext(ThreadSwitchContext)
  const pages = useContext(PageContext)
  return (target, project) => {
    pages?.close()
    if (beginRef?.current) beginRef.current(target, project)
    else document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
  }
}

type PendingSwitch = {
  from: string
  to: string | null
  text?: string
  submit?: boolean
  project?: string | null
}

function projectMetadata(custom: Record<string, unknown> | undefined, project?: string | null) {
  const { projectId: _old, ...rest } = custom ?? {}
  return project ? { ...rest, projectId: project } : rest
}

export function useSwitchInput(input: RefObject<HTMLTextAreaElement | null>) {
  const aui = useAui()
  const beginRef = useContext(ThreadSwitchContext)
  const pending = useRef<PendingSwitch | null>(null)
  const [buffer, setBuffer] = useState<string>()
  const submit = useRef<{ threadId: string; draft: ReturnType<typeof aui.composer.getState> } | null>(null)
  const id = useAuiState(s => s.threads.mainThreadId)
  const loading = useAuiState(s => s.thread.isLoading)
  const error = useAuiState(s => s.threads.switchError)

  // 全选后覆盖成同样的文字也会触发 input，但不会触发 composer.textChange。
  // 立即撤销恢复标记，避免同一事件里回车时附带上次的文档。
  function markNewDraft() {
    const { restoredMessage, ...custom } = aui.composer.getState().runConfig.custom ?? {}
    if (restoredMessage) aui.composer.setRunConfig({ custom })
  }

  // Trigger / New 仍由 assistant-ui 切换。首次挂载前输入框还绑定在旧会话上，不能写入它的草稿。
  useLayoutEffect(() => {
    if (!beginRef) return
    beginRef.current = (to, project) => {
      const from = aui.threads.getState().mainThreadId
      // 切出的会话仍会挂载，不能让它在后台持续收音或朗读。
      if (from !== to) {
        if (aui.composer.getState().dictation) aui.composer.stopDictation()
        if (aui.thread.getState().speech) aui.thread.stopSpeaking()
      }
      if (from === to && project !== undefined) {
        const item = aui.threads.item({ id: from })
        item.updateCustom(projectMetadata(item.getState().custom, project))
        aui.composer.setRunConfig({})
      }
      pending.current = from === to ? null : { from, to, project }
      submit.current = null
      setBuffer(undefined)
      input.current?.focus({ preventScroll: true })
      if (from !== to) input.current?.select()
    }
    return () => { beginRef.current = null }
  }, [aui, beginRef, input])

  useAuiEvent("threads.selectionChanged", ({ threadId }) => {
    const next = pending.current
    if (!next) return
    pending.current = null
    setBuffer(undefined)
    if (threadId !== (next.to ?? aui.threads.getState().newThreadId)) return
    if (next.project !== undefined) {
      const item = aui.threads.item({ id: threadId })
      item.updateCustom(projectMetadata(item.getState().custom, next.project))
      aui.composer.setRunConfig({})
    }
    if (next.text === undefined) return
    markNewDraft()
    aui.composer.setText(next.text, { origin: "user" })
    if (next.submit) submit.current = { threadId, draft: aui.composer.getState() }
  })

  // 等历史和输入都就绪后再预检，避免先按空历史估算，发送时才带上旧消息。
  useLayoutEffect(() => {
    if (buffer !== undefined || loading || !submit.current) return
    const target = submit.current
    submit.current = null
    if (target.threadId === id && sameDraft(target.draft, aui.composer.getState())) input.current?.form?.requestSubmit()
  }, [id, input, buffer, loading, aui])

  function intercept(event: SyntheticEvent) {
    const next = pending.current
    if (!next || next.from !== aui.threads.getState().mainThreadId || error?.threadId === next.to) return
    event.preventDefault()
    return next
  }
  function captureText(event: SyntheticEvent<HTMLTextAreaElement>) {
    submit.current = null
    const next = intercept(event)
    if (!next) {
      if (event.type === "input") markNewDraft()
      return
    }
    next.submit = false
    next.text = event.currentTarget.value
    setBuffer(next.text)
  }
  return {
    inputProps: {
      ...(buffer === undefined || error ? {} : { value: buffer }),
      onInput: captureText,
      onChange: captureText,
      onCompositionEnd: captureText,
    },
    deferSubmit(event: SyntheticEvent) {
      const next = intercept(event)
      if (next) next.submit = !!next.text?.trim()
      else if (aui.thread.getState().isLoading) {
        event.preventDefault()
        submit.current = { threadId: aui.threads.getState().mainThreadId, draft: aui.composer.getState() }
      } else return false
      return true
    },
  }
}
