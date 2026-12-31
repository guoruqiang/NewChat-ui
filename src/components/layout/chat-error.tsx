import { activity, notice } from "@/i18n/notices"
import { useT } from "@/i18n"
import {
  ActionBarPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAuiState,
} from "@assistant-ui/react"
import { isAssistantError } from "@assistant-ui/core"
import { errorHints } from "@/app/chat-errors"
import { useCompactReader, useContextCheck } from "./use-context-check"
import { site } from "@/config/site"
import { AuthNotice } from "@/features/auth/auth-notice"
import { isPartialRevision } from "@/features/artifacts/grant"
import { getAuthNotice } from "@/features/auth/auth-store"
import { getSession } from "@/lib/api/session"
import type { TaskState } from "@/runtime/tasks/state"
import { useLogin } from "./login-context"

const action =
  "shrink-0 rounded-full border border-current/20 px-3 py-1 text-sm font-medium hover:bg-foreground/5"

export function LoginExpired({ expired }: { expired?: boolean }) {
  const t = useT()
  const login = useLogin()
  if (!expired) {
    return (
      <div className="mb-4 text-center empty:hidden">
        <AuthNotice />
      </div>
    )
  }
  return (
    <div className="mb-4 flex flex-wrap items-center justify-center gap-2 text-sm wrap-anywhere" role="alert">
      {notice(getAuthNotice() ?? errorHints.auth)}
      <button
        className={action}
        type="button"
        onClick={login}
      >
        {t("重新登录")}
      </button>
    </div>
  )
}

function MessageErrorDetail() {
  const t = useT()
  const login = useLogin()
  const status = useAuiState((s) => s.message.status)
  const imageAction = useAuiState(s => s.thread.messages[s.message.index - 1]?.metadata.custom.imageAction === true)
  const imageRegion = useAuiState(s => s.thread.messages[s.message.index - 1]?.metadata.custom.imageRegion === true)
  const partial = useAuiState(s => isPartialRevision(s.thread.messages, s.message.index))
  const task = useAuiState(s => {
    const part = s.message.parts.find(p => p.type === "data" && p.name === "task")
    return part?.type === "data" ? part.data as TaskState : undefined
  })
  const failed = status?.type === "incomplete" && status.reason === "error"
  const error = failed && isAssistantError(status.error) ? status.error : undefined
  const code = error?.code
  const retry = useContextCheck(code === "context" ? "recent" : "retry")
  const compact = useContextCheck("compact")
  const reader = useCompactReader()
  const canCompact = useAuiState(s => !!reader && code === "context" && s.message.index > 1 && s.message.metadata.custom.mode !== "compact")
  if (!failed) return null
  return (
    <ErrorPrimitive.Root className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
      <span className="min-w-32 flex-1 wrap-anywhere">
        {code === "server" && error?.message !== errorHints.server && t("生成回复时出错。")}
        {activity(error?.message ?? errorHints.server)}
        {partial && <> {t(imageAction ? "请从图片菜单重新选择操作。" : imageRegion ? "请回到图片预览重新框选区域。" : task?.artifacts?.length ? "新版本已保存，请在成果工作区核对。" : "请回到成果工作区重新选择要修改的内容。")}</>}
      </span>
      {code === "quota" && site.consoleUrl && getSession()?.apiBase === site.apiBase ? (
        <a className={action} target="_blank" rel="noopener noreferrer" href={site.consoleUrl}>
          {t("去充值")}
        </a>
      ) : code === "model" ? (
        <button
          type="button"
          className={action}
          onClick={() =>
            document
              .querySelector<HTMLElement>("[data-model-picker] [role=combobox], [data-model-picker] button")
              ?.click()
          }
        >
          {t("切换模型")}
        </button>
      ) : code === "auth" ? (
        <button
          type="button"
          className={action}
          onClick={login}
        >
          {t("重新登录")}
        </button>
      ) : task?.phase === "interrupted" || partial ? null : <>
        {canCompact && <ActionBarPrimitive.Reload onClick={compact} className={action}>
          {t("压缩后重新发送")}
        </ActionBarPrimitive.Reload>}
        <ActionBarPrimitive.Reload onClick={retry} className={action}>
          {code === "context" ? t("只保留最近几轮后重新发送") : t("重试")}
        </ActionBarPrimitive.Reload>
      </>}
    </ErrorPrimitive.Root>
  )
}

export function ChatError() {
  return (
    <MessagePrimitive.Error>
      <MessageErrorDetail />
    </MessagePrimitive.Error>
  )
}
