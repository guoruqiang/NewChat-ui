import { useEffect, useRef, useState, type FormEvent } from "react"
import { EyeIcon, EyeOffIcon, GlobeIcon, KeyRoundIcon, LockKeyholeIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { manualApiBase, site } from "@/config/site"
import { serverDetail } from "@/lib/api/errors"
import { groupHint } from "@/lib/model-catalog"
import { ApiError } from "@/lib/types"
import { authStore, signInWithApiKey } from "./auth-store"
import { isApiKey } from "./parse-hash"

function failureMessage(error: unknown) {
  if (error instanceof ApiError) {
    const detail = serverDetail(error)
    if (error.status === 401 || error.status === 403) return "API 密钥无效或没有访问权限，请检查 API 密钥和分组设置。" + detail
    if (error.kind === "rate") return "验证过于频繁，请稍后再试。" + groupHint + detail
    return "获取模型列表失败，请核对接口地址和网络。" + groupHint + detail
  }
  return "API 密钥未保存，请检查浏览器存储权限或刷新页面后重试。"
}

type LoginProps = { draft?: string; onClose: () => void }
type FormProps = LoginProps & { currentBase?: string; busy?: boolean; onCancel?: () => void }

// 弹窗和「设置 → 账户」共用：校验地址和密钥，验证通过后关闭。取消或卸载时中止验证。
function useKeySignIn(draft: string | undefined, onClose: () => void, busy?: boolean) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => () => pending.current?.abort(), [])

  // 空白内容直接拦下并提示，避免误触时拿空值去验证。
  async function submit(event: FormEvent<HTMLFormElement>, address: string) {
    event.preventDefault()
    if (pending.current || busy) return
    const value = input.current?.value.trim()
    if (!value) {
      setError("请输入 API 密钥。")
      input.current?.focus()
      return
    }
    if (!address.trim()) {
      setError("请填写接口根地址。")
      return
    }
    let base: string
    try {
      base = manualApiBase(address)
    } catch (reason) {
      setError((reason as Error).message)
      return
    }
    if (!isApiKey(value)) {
      setError("请输入以 sk- 开头、不含空格的 API 密钥。")
      input.current?.focus()
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setSaving(true)
    setError("")
    try {
      await signInWithApiKey(value, controller.signal, draft, base)
      onClose()
    } catch (reason) {
      if (controller.signal.aborted) return
      pending.current = null
      setSaving(false)
      setError(failureMessage(reason))
    }
  }

  return { input, saving, error, setError, submit }
}

export function ApiKeyForm({ currentBase, draft, busy, onClose, onCancel }: FormProps) {
  const { input, saving, error, setError, submit } = useKeySignIn(draft, onClose, busy)
  const [visible, setVisible] = useState(false)
  const [address, setAddress] = useState(currentBase ?? site.apiBase)
  const changed = address.trim().replace(/\/+$/, "") !== (currentBase ?? site.apiBase)

  return (
    <form className="grid min-w-0 gap-4" onSubmit={event => submit(event, address)} onChange={() => setError("")}>
      <div className="grid gap-2">
        <div className="flex items-center justify-between">
          <label htmlFor="api-key" className="flex items-center gap-2 font-medium">
            <KeyRoundIcon className="size-4" />{currentBase ? "更换 API 密钥" : "API 密钥"}
          </label>
          {onCancel && <Button type="button" variant="link" className="h-5 px-0 text-xs" disabled={saving} onClick={onCancel}>取消</Button>}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Input
              id="api-key" ref={input} type={visible ? "text" : "password"}
              aria-label={currentBase ? "新 API 密钥" : "API 密钥"}
              autoComplete="off" autoCapitalize="none" spellCheck={false}
              placeholder={currentBase ? "输入新的 API 密钥" : "sk-…"} className="h-9 pr-10" readOnly={saving} autoFocus={!!onCancel}
              aria-invalid={!!error} aria-describedby={error ? "api-key-error" : undefined}
            />
            <Button
              type="button" variant="ghost" size="icon" className="absolute top-0.5 right-1"
              aria-label={visible ? "隐藏 API 密钥" : "显示 API 密钥"} onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
          </div>
          <Button type="submit" size="lg" disabled={saving || busy}>
            {saving ? "正在验证…" : currentBase ? "验证并更换" : "验证并登录"}
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2">
        <div className="flex items-center justify-between">
          <label htmlFor="api-address" className="flex items-center gap-2 font-medium">
            <GlobeIcon className="size-4" />接口根地址
          </label>
          {site.allowApiBaseEdit ? (
            <Button type="button" variant="link" className="h-5 px-0 text-xs" disabled={saving || address === site.apiBase}
              onClick={() => { setAddress(site.apiBase); setError("") }}>恢复默认</Button>
          ) : (
            <span className="text-muted-foreground flex items-center gap-1 text-xs"><LockKeyholeIcon className="size-3" />由站点指定</span>
          )}
        </div>
        {site.allowApiBaseEdit ? (
          <Input id="api-address" value={address} onChange={e => setAddress(e.target.value)}
            autoComplete="off" spellCheck={false} readOnly={saving} className="h-9" placeholder="https://api.example.com" />
        ) : <output id="api-address" className="bg-muted/60 rounded-lg px-3 py-2 font-mono text-xs break-all">{address}</output>}
        <p className="text-muted-foreground text-xs leading-5">
          {changed ? "请确认新地址可信，重新输入 API 密钥并验证。验证通过后切换接口。" :
            currentBase ? "对话和模型按接口地址与 API 密钥分别保存在本机。" : "API 密钥保存在本机，只发送到上方接口。"}
        </p>
      </div>
      {error && <p id="api-key-error" role="alert" className="text-destructive text-sm">{error}</p>}
    </form>
  )
}

// 按 ChatGPT 登录弹窗排版：上方是 New API 登录（开启 OAuth 时走授权），下方用 API 密钥登录。
// 接口地址由站点指定时不显示，开放修改时才出现地址输入框。
export function LoginDialog({ draft, onClose }: LoginProps) {
  const redirect = site.hasLoginRedirect
  const { input, saving, error, setError, submit } = useKeySignIn(draft, onClose)
  const [address, setAddress] = useState(site.apiBase)

  function signIn() {
    onClose()
    authStore.redirectToLogin(draft)
  }

  const field = "h-[52px] rounded-full bg-[#f9f9f9] px-5 text-base md:text-base dark:bg-white/5"
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="gap-0 rounded-[28px] px-6 pt-10 pb-8 sm:max-w-[448px] sm:px-10">
        <DialogHeader className="mb-7 items-center gap-3 text-center">
          <DialogTitle className="text-[28px] leading-tight font-normal">登录</DialogTitle>
          <DialogDescription className="text-foreground text-base leading-6 text-balance">
            登录后即可对话，并上传文件、图片等内容。
          </DialogDescription>
        </DialogHeader>
        {redirect && <>
          <Button variant="outline" className="h-[52px] w-full rounded-full text-base font-normal" onClick={signIn}>
            {site.loginLabel}
          </Button>
          <div className="text-muted-foreground my-5 flex items-center gap-4 text-sm">
            <span className="bg-border h-px flex-1" />或<span className="bg-border h-px flex-1" />
          </div>
        </>}
        <form className="grid gap-3" noValidate onChange={() => setError("")}
          onSubmit={event => submit(event, site.allowApiBaseEdit ? address : site.apiBase)}>
          {site.allowApiBaseEdit && (
            <Input aria-label="接口根地址" value={address} onChange={e => setAddress(e.target.value)}
              autoComplete="off" spellCheck={false} readOnly={saving} placeholder="接口根地址，例如 https://api.example.com"
              className={field} />
          )}
          <Input ref={input} type="password" aria-label="API 密钥" placeholder="API 密钥（sk-…）"
            autoComplete="off" autoCapitalize="none" spellCheck={false} readOnly={saving}
            aria-invalid={!!error} aria-describedby={error ? "login-error" : undefined} className={field} />
          {error && <p id="login-error" role="alert" className="text-destructive px-2 text-sm">{error}</p>}
          <Button type="submit" disabled={saving} className="h-[52px] w-full rounded-full text-base font-normal">
            {saving ? "正在验证…" : "使用 API 密钥登录"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
