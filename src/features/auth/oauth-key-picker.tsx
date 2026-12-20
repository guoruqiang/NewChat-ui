import { useEffect, useReducer, useRef, useState } from "react"
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import type { Session } from "@/lib/types"
import { failureMessage } from "./key-error"
import { redirectToOAuth, switchOAuthKey } from "./auth-store"
import { loadKeySummaries, oauthKeyOptions, rememberOAuthKeys } from "./oauth-keys"

export function OAuthKeyPicker({ session, busy }: { session: Session; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const pending = useRef<AbortController | null>(null)
  const [, refresh] = useReducer(value => value + 1, 0)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void loadKeySummaries(session, controller.signal, refresh)
    return () => controller.abort()
  }, [session, open])

  const options = oauthKeyOptions(session)
  if (!options) return null
  if (options.items.length === 1) {
    return (
      <div className="flex items-center justify-between gap-2 py-4">
        <span className="font-medium">其他授权密钥</span>
        <Button variant="outline" size="lg" className="rounded-full px-4" disabled={busy}
          onClick={() => void redirectToOAuth("assign")}>重新授权获取</Button>
      </div>
    )
  }

  async function choose(value: string) {
    if (pending.current || busy || Number(value) === options?.selected) return
    const controller = new AbortController()
    pending.current = controller
    setError("")
    setSaving(true)
    try {
      await switchOAuthKey(session, Number(value), controller.signal)
    } catch (reason) {
      if (!controller.signal.aborted) setError(failureMessage(reason))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  function remember(value: boolean) {
    try {
      rememberOAuthKeys(session, value)
      setError("")
      refresh()
    } catch (reason) {
      setError(failureMessage(reason))
    }
  }

  const active = options.items[options.selected]
  return (
    <div className="grid gap-3 py-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">当前密钥</span>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger aria-label={`切换 API 密钥，${active.label}`}
            disabled={busy || saving} render={<Button variant="outline" size="lg" className="rounded-full px-4" />}>
            {saving ? "正在验证…" : active.label} <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)] rounded-xl">
            <DropdownMenuRadioGroup value={String(options.selected)} onValueChange={choose}>
              {options.items.map(({ label, summary }, index) => (
                <DropdownMenuRadioItem key={index} value={String(index)} closeOnClick className="min-h-12 px-3">
                  <span className="grid">
                    <span>{label}</span>
                    <span className="text-muted-foreground text-xs">{summary ?? "正在检查模型…"}</span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {!options.shared && <p className="text-muted-foreground text-xs">未取得用户 ID，切换密钥会切换本机对话记录。</p>}
      <label className="flex items-center justify-between gap-2">
        在此设备记住全部密钥
        <Switch checked={options.remember} onCheckedChange={remember} disabled={saving} />
      </label>
      <p className="text-muted-foreground text-xs">
        {options.remember ? "本浏览器将保存全部授权密钥，退出登录时移除。"
          : "刷新后只保留当前密钥。请仅在私人设备上开启。"}
      </p>
      {error && <p role="alert" className="text-destructive text-sm wrap-anywhere">{error}</p>}
    </div>
  )
}
