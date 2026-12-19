import { useEffect, useRef, useState, type FormEvent } from "react"
import { EyeIcon, EyeOffIcon, GlobeIcon, KeyRoundIcon, LockKeyholeIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { manualApiBase, site } from "@/config/site"
import { serverDetail } from "@/lib/api/errors"
import { groupHint } from "@/lib/model-catalog"
import { ApiError } from "@/lib/types"
import { signInWithApiKey } from "./auth-store"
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
type FormProps = LoginProps & { currentBase?: string; busy?: boolean }

export function ApiKeyForm({ currentBase, draft, busy, onClose }: FormProps) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [visible, setVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [address, setAddress] = useState(currentBase ?? site.apiBase)
  const changed = address.trim().replace(/\/+$/, "") !== (currentBase ?? site.apiBase)

  useEffect(() => () => pending.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || busy) return
    let base: string
    try {
      base = manualApiBase(address)
    } catch (reason) {
      setError((reason as Error).message)
      return
    }
    const value = input.current?.value.trim()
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

  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit} onChange={() => setError("")}>
      <div className="grid gap-2">
        <label htmlFor="api-key" className="flex items-center gap-2 font-medium">
          <KeyRoundIcon className="size-4" />{currentBase ? "更换 API 密钥" : "API 密钥"}
        </label>
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Input
              id="api-key" ref={input} type={visible ? "text" : "password"}
              aria-label={currentBase ? "新 API 密钥" : "API 密钥"}
              autoComplete="off" autoCapitalize="none" spellCheck={false}
              placeholder={currentBase ? "输入新的 API 密钥" : "sk-…"} className="h-9 pr-10" readOnly={saving}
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

export function ApiKeyDialog(props: LoginProps) {
  return (
    <Dialog open onOpenChange={open => { if (!open) props.onClose() }}>
      <DialogContent className="rounded-2xl p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>使用 API 密钥登录</DialogTitle>
          <DialogDescription className="sr-only">核对接口地址并验证 API 密钥。</DialogDescription>
        </DialogHeader>
        <ApiKeyForm {...props} />
        <Button variant="outline" className="justify-self-end" onClick={props.onClose}>取消</Button>
      </DialogContent>
    </Dialog>
  )
}
