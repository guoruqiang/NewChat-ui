import { imageTools } from "@/lib/image-data"
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react"
import { useAui, useAuiState, type RunConfig } from "@assistant-ui/react"
import { localLabel, useT } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { authStore } from "@/features/auth/auth-store"
import { taskMode, useFeature } from "@/lib/chat-options"
import { hideKeyboard } from "@/lib/keyboard"
import { activeTask, canContinue, takeContinue } from "@/runtime/tasks/active"
import { claimRecovery, keyMatches, rememberRecovery, resumable, saveError, scopeError } from "@/runtime/tasks/recovery"
import type { TaskState } from "@/runtime/tasks/state"

export default function TaskRecovery({ task }: { task: TaskState }) {
  const t = useT()
  const aui = useAui()
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState("")
  const busy = useRef(false)
  const current = useAuiState(s => s.thread.messages.at(-1)?.id === s.message.id && !s.thread.isRunning)
  const model = useAuiState(s => s.modelContext.modelName)
  const custom = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom)
  const session = useSyncExternalStore(authStore.subscribe, getSession)
  const [enabled] = useFeature(task.mode)
  const canResume = current && enabled && resumable(task) && !!taskMode(task.mode)
  const matches = keyMatches(task, session) && model === task.model && (custom?.locked ? undefined : custom?.projectId) === task.projectId
  const pending = task.uncertain?.map(name => name === "model" ? t("模型请求") : name === "web_run" ? t("搜索网页")
    : name === "run_code" ? t("运行代码")
    : imageTools.includes(name) ? t("创建图像") : name)
  const resume = async () => {
    if (busy.current || !session || !matches || !canResume || activeTask(task.id, session)) return
    busy.current = true
    setError("")
    try {
      const message = aui.thread.getState().messages.at(-1)
      if (message?.role !== "assistant" || message.id !== task.messageId) throw new Error(scopeError)
      const item = aui.threads.item("main").getState()
      const recovery = await claimRecovery(task, session, !!task.temporary, message.content)
      const thread = aui.thread.getState()
      const latest = aui.threads.item("main").getState().custom
      if (getSession() !== session || thread.isRunning || thread.messages.at(-1)?.id !== task.messageId ||
          thread.messages.at(-2)?.id !== task.parentId || item.id !== aui.threads.getState().mainThreadId ||
          (latest?.locked ? undefined : latest?.projectId) !== task.projectId ||
          aui.modelContext.getState().modelName !== task.model || !taskMode(task.mode)) {
        recovery.release()
        throw new Error(scopeError)
      }
      const runConfig: RunConfig = { custom: { mode: task.mode, resumeTask: true, compact: message.metadata.custom.compact } }
      rememberRecovery(runConfig, recovery)
      aui.thread.startRun({ parentId: task.parentId, sourceId: task.messageId, runConfig })
      setConfirm(false)
    } catch (err) {
      setError(err instanceof Error && err.name === "Error" ? err.message : "无法读取已保存的任务。")
      busy.current = false
    }
  }
  // 离开期间那一轮的结果已经取回，接着做就是原任务本来的下一步，不必再问。用户已开始写别的就不打断。
  const proceed = useEffectEvent(() => {
    if (document.visibilityState === "hidden" || !canContinue(task.id) || !canResume || !matches || task.uncertain?.length) return
    // 消息里的 aui.composer 是这条消息的编辑框，主输入框要从会话取。
    if (!aui.thread.composer().getState().isEmpty) return
    takeContinue(task.id)
    // 开始生成会让输入框获得焦点。用户没在输入时不弹出键盘。
    const typing = document.activeElement?.matches("[data-chat-input]")
    void resume().then(() => { if (!typing) hideKeyboard() })
  })
  useEffect(() => {
    const timer = setTimeout(() => proceed())
    const visible = () => proceed()
    document.addEventListener("visibilitychange", visible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [task, canResume, matches])
  if (task.readOnly) return <p className="text-muted-foreground text-xs">{t("这是导入的只读记录。")}</p>
  if (!canResume && !task.storageFailed) return null
  const button = "hover:bg-muted rounded-full border px-3 py-2 text-sm"
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {task.storageFailed && <p role="alert">{t(saveError)}</p>}
    {!!pending?.length && <p className="text-muted-foreground w-full">{t("待核对 · {items}", { items: pending.join(" / ") })}</p>}
    {canResume && (!matches ? <p>{t(scopeError)}</p> : confirm ? <>
      <p className="w-full">{t("仅重做未完成的步骤，可能再次消耗额度。")}</p>
      <button type="button" className={button} onClick={resume}>{t("确认恢复")}</button>
      <button type="button" className={button} onClick={() => setConfirm(false)}>{t("取消")}</button>
    </> : <button type="button" className={button} onClick={() => setConfirm(true)}>{t("从已保存步骤继续")}</button>)}
    {error && <p role="alert">{localLabel(error)}</p>}
  </div>
}
