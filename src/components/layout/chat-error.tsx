import {
  ActionBarPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react"
import { isAssistantError } from "@assistant-ui/core"
import { errorHints, userText } from "@/app/chat-errors"
import { site } from "@/config/site"
import { AuthNotice } from "@/features/auth/auth-notice"
import { getAuthNotice } from "@/features/auth/auth-store"
import { getSession } from "@/lib/api/session"
import { useLogin } from "./login-context"

const action =
  "shrink-0 rounded-full border border-current/20 px-3 py-1 text-sm font-medium hover:bg-foreground/5"

export function LoginExpired({ expired }: { expired?: boolean }) {
  const login = useLogin()
  if (!expired) {
    return (
      <div className="mb-4 text-center empty:hidden">
        <AuthNotice />
      </div>
    )
  }
  return (
    <div className="mb-4 flex flex-wrap items-center justify-center gap-2 text-sm" role="alert">
      {getAuthNotice() ?? errorHints.auth}
      <button
        className={action}
        type="button"
        onClick={login}
      >
        重新登录
      </button>
    </div>
  )
}

function MessageErrorDetail() {
  const aui = useAui()
  const login = useLogin()
  const status = useAuiState((s) => s.message.status)
  if (status?.type !== "incomplete" || status.reason !== "error") return null
  const error = isAssistantError(status.error) ? status.error : undefined
  const code = error?.code
  const retry = () => {
    const draft = aui.thread.composer().getState().text
    if (draft && draft === userText(aui.thread.getState().messages)) aui.thread.composer().setText("")
  }
  return (
    <ErrorPrimitive.Root className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
      <span className="line-clamp-3 min-w-32 flex-1 wrap-anywhere">
        {code === "server" && error?.message !== errorHints.server && "生成回复时出错。"}
        {error?.message ?? errorHints.server}
      </span>
      {code === "quota" && site.consoleUrl && getSession()?.apiBase === site.apiBase ? (
        <a className={action} target="_blank" rel="noopener noreferrer" href={site.consoleUrl}>
          去充值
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
          切换模型
        </button>
      ) : code === "auth" ? (
        <button
          type="button"
          className={action}
          onClick={login}
        >
          重新登录
        </button>
      ) : (
        <ActionBarPrimitive.Reload onClick={retry} className={action}>
          重试
        </ActionBarPrimitive.Reload>
      )}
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
