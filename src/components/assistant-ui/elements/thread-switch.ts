import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from "react"
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react"

export type BeginThreadSwitch = (target: string | null, project?: string | null) => void
export const ThreadSwitchContext = createContext<RefObject<BeginThreadSwitch | null> | null>(null)

export function useBeginThreadSwitch(): BeginThreadSwitch {
  const beginRef = useContext(ThreadSwitchContext)
  return (target, project) => {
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

export function useSwitchInput(input: RefObject<HTMLTextAreaElement | null>) {
  const aui = useAui()
  const beginRef = useContext(ThreadSwitchContext)
  const pending = useRef<PendingSwitch | null>(null)
  const [buffer, setBuffer] = useState<string>()
  const submit = useRef<string | null>(null)
  const id = useAuiState(s => s.threads.mainThreadId)
  const error = useAuiState(s => s.threads.switchError)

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
        aui.threads.item({ id: from }).updateCustom(project ? { projectId: project } : {})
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
      aui.threads.item({ id: threadId }).updateCustom(next.project ? { projectId: next.project } : {})
      aui.composer.setRunConfig({})
    }
    if (next.text === undefined) return
    aui.composer.setText(next.text, { origin: "user" })
    if (next.submit) submit.current = threadId
  })

  // 等目标输入框显示刚才的文字，再走原表单的模型、附件和重试检查。
  useLayoutEffect(() => {
    if (buffer !== undefined || !submit.current) return
    const target = submit.current
    submit.current = null
    if (target === id) input.current?.form?.requestSubmit()
  }, [id, input, buffer])

  function intercept(event: SyntheticEvent) {
    const next = pending.current
    if (!next || next.from !== aui.threads.getState().mainThreadId || error?.threadId === next.to) return
    event.preventDefault()
    return next
  }
  function captureText(event: SyntheticEvent<HTMLTextAreaElement>) {
    const next = intercept(event)
    if (!next) return
    next.text = event.currentTarget.value
    setBuffer(next.text)
  }
  return {
    inputProps: {
      ...(buffer === undefined || error ? {} : { value: buffer }),
      onChange: captureText,
      onCompositionEnd: captureText,
    },
    deferSubmit(event: SyntheticEvent) {
      const next = intercept(event)
      if (!next) return false
      next.submit = !!next.text?.trim()
      return true
    },
  }
}
