import { useContext, useEffect, useState } from "react"
import { ScheduleContext } from "@/features/schedule/runner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useT } from "@/i18n"
import { getAccountId } from "@/lib/api/session"
import { cooldown, lockNow, pinKey, setPin, setThreadLocks, unlock, useUnlocked } from "."

function PinForm({ account, create, onDone }: { account: string; create: boolean; onDone(): void }) {
  const t = useT()
  const [pin, setValue] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [remaining, setRemaining] = useState(() => cooldown(account))
  useEffect(() => {
    if (!remaining) return
    const timer = window.setTimeout(() => setRemaining(cooldown(account)), Math.min(1000, remaining))
    return () => window.clearTimeout(timer)
  }, [account, remaining])
  return <form className="grid gap-2" onSubmit={async event => {
    event.preventDefault()
    if (busy || remaining) return
    if (!/^\d{4,8}$/.test(pin)) return setError(t("请输入 4 至 8 位数字。"))
    setBusy(true)
    try {
      const ok = await (create ? setPin : unlock)(account, pin)
      if (getAccountId() !== account) return lockNow()
      if (ok) onDone()
      else {
        setValue("")
        setRemaining(cooldown(account))
        setError(t(create ? "无法保存 PIN。" : "PIN 错误。"))
      }
    } catch { setError(t("无法读写本机 PIN，请检查浏览器权限。")) }
    finally { setBusy(false) }
  }}>
    <div className="flex gap-2">
      <Input autoFocus={!create} type="password" placeholder={t("4 至 8 位数字")} aria-label="PIN" inputMode="numeric"
        autoComplete="off" value={pin} onChange={event => setValue(event.target.value)} disabled={busy || !!remaining} />
      <Button type="submit" disabled={busy || !!remaining}>{t(create ? "设置 PIN" : "解锁")}</Button>
    </div>
    {remaining ? <>
      <p role="alert" className="sr-only">{t("连续输错 5 次，请等待倒计时结束后重试。")}</p>
      <p role="timer" className="text-destructive text-sm">
        {t("连续输错 5 次，请在 {n} 秒后重试。", { n: Math.ceil(remaining / 1000) })}
      </p>
    </> : error && <p role="alert" className="text-destructive text-sm">{error}</p>}
  </form>
}

export function UnlockDialog({ account, close, open }: { account: string; close(): void; open(): void }) {
  const t = useT()
  return <Dialog open onOpenChange={value => { if (!value) close() }}>
    <DialogContent>
      <DialogTitle>{t("已锁定的对话")}</DialogTitle>
      <DialogDescription>{t("输入 PIN 后，本页可查看所有已锁定对话。")}</DialogDescription>
      <PinForm account={account} create={false} onDone={open} />
    </DialogContent>
  </Dialog>
}

export default function PinSettings({ account }: { account: string }) {
  const t = useT()
  const threads = useContext(ScheduleContext)!
  const unlocked = useUnlocked()
  const [saved, setSaved] = useState(() => !!localStorage.getItem(pinKey(account)))
  const [confirm, setConfirm] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [failed, fail] = useState(false)
  async function clear() {
    setClearing(true)
    fail(false)
    try {
      // 先读出其他标签页新建并锁定的会话，避免清除 PIN 后仍留着锁定标记。
      await threads.reload()
      await setThreadLocks(threads, Object.keys(threads.getState().threadItems), false)
      localStorage.removeItem(pinKey(account))
      lockNow()
      setSaved(false)
      setConfirm(false)
    } catch {
      fail(true)
    } finally { setClearing(false) }
  }
  return <section className="grid gap-3 py-4">
    <h3 className="font-medium">{t("锁定对话")}</h3>
    <p className="text-muted-foreground text-sm">{t("本机 PIN 只防旁人翻看，不加密本机记录和备份。刷新或页面隐藏 5 分钟后自动锁定。")}</p>
    {!saved ? <PinForm account={account} create onDone={() => setSaved(true)} /> :
      <div className="flex flex-wrap gap-2">
        {unlocked && <Button variant="outline" onClick={lockNow}>{t("立即锁定")}</Button>}
        {confirm ? <>
          <p className="w-full">{t("确定清除 PIN 并解锁全部对话（包括已归档）？")}</p>
          {failed && <p role="alert">{t("设置保存失败，请检查本机存储权限和可用空间。")}</p>}
          <Button variant="outline" disabled={clearing} onClick={() => setConfirm(false)}>{t("取消")}</Button>
          <Button variant="destructive" disabled={clearing} onClick={clear}>{t("确认清除 PIN")}</Button>
        </> : <Button variant="outline" onClick={() => setConfirm(true)}>{t("清除 PIN 并解锁全部对话")}</Button>}
      </div>}
  </section>
}
