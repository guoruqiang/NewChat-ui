import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Choice } from "@/components/layout/choice"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { site } from "@/config/site"
import { localLabel, useLanguage, useT, type Phrase } from "@/i18n"
import { notice } from "@/i18n/notices"
import { originalsOn, setOriginals, syncLock, type Config, type Failure, type Status } from "./config"
import { WrongPassword, type Vault } from "./crypto"
import { DavError, type Drive } from "./dav"
import { syncNow, syncSupported, useSync } from "./scheduler"
import { connect, disable, driveUrl, enable } from "./setup"

const guide = "https://github.com/guoruqiang/NewChat-ui/blob/main/docs/DEPLOY.md#网盘同步"
const jianguoyun = "jianguoyun"
const shortest = 8

/** 浏览器直接连接的网盘，地址由用户填写。 */
const direct: Record<string, { name: Phrase; address: string; help: Phrase }> = {
  nextcloud: {
    name: "Nextcloud", address: "https://cloud.example.com/remote.php/dav/files/name/",
    help: "需要管理员安装 WebAppPassword 插件，并在其中加入本站地址 {origin}。应用密码在「设置 → 安全」里生成。",
  },
  openlist: {
    name: "OpenList", address: "https://files.example.com/dav/",
    help: "账号要有 WebDAV 读取和管理权限，存储的 WebDAV 策略要设为本地代理，并允许本站地址 {origin} 跨域访问。应用密码填 OpenList 的登录密码。",
  },
  webdav: {
    name: "其他 WebDAV", address: "https://dav.example.com/",
    help: "网盘要使用 HTTPS，并允许本站地址 {origin} 跨域访问。",
  },
}

// 名称由部署方填写的网盘显示原文。
function choices(t: ReturnType<typeof useT>) {
  const servers = site.syncServers.map(({ id, name }) => [id, id === jianguoyun ? t("坚果云") : name])
  return Object.fromEntries([
    ...servers.filter(([id]) => id === jianguoyun),
    ...site.syncCustom ? Object.entries(direct).map(([id, { name }]) => [id, localLabel(name)]) : [],
    ...servers.filter(([id]) => id !== jianguoyun),
  ]) as Record<string, string>
}

const reasons: Record<Failure["problem"], Phrase> = {
  network: "连不上网盘，请检查网络后重试。",
  redirect: "网盘把请求转到了别的地址。请确认地址完整，并让网盘中转下载。",
  account: "网盘账号或应用密码不对。",
  denied: "网盘不允许这个账号读写，请检查权限。",
  busy: "网盘限制了请求次数，稍后自动重试。",
  space: "网盘空间不足，请清理后重试。",
  large: "文件超过了网盘的大小上限。",
  missing: "网盘里的同步数据不见了。本机记录还在，停用后可以重新设置。",
  replaced: "网盘里的同步数据已经重新设置过，请停用后再设置一次。",
  stopped: "设置已变更，请重试。",
  other: "网盘没有完成这次请求。",
  unknown: "同步出错，本机记录不受影响。",
}

function reason({ problem, status, detail }: Failure, phrase = reasons[problem]) {
  return [notice(detail || phrase), status && "HTTP " + status].filter(Boolean).join(" ")
}

function Setup({ account, onClose }: { account: string; onClose(): void }) {
  const t = useT()
  const names = choices(t)
  const [kind, setKind] = useState(Object.keys(names)[0])
  const [address, setAddress] = useState("")
  const [user, setUser] = useState("")
  const [password, setPassword] = useState("")
  // 连接成功后才问同步密码。vault 为空表示网盘里还没有同步数据。
  const [found, setFound] = useState<{ drive: Drive; vault?: Vault }>()
  const [secret, setSecret] = useState("")
  const [again, setAgain] = useState("")
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const pending = useRef<AbortController>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  const custom = Object.hasOwn(direct, kind) ? direct[kind] : undefined

  async function run(job: (signal: AbortSignal) => Promise<void>) {
    const controller = pending.current = new AbortController()
    setWorking(true)
    setError("")
    try { await job(controller.signal) } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof WrongPassword) setError(t("同步密码不对，请重新输入。"))
      else if (error instanceof DavError) {
        setError(reason({ problem: error.problem, status: error.status, detail: error.message },
          error.problem === "network" && custom ? "连不上这个地址。请检查地址和证书，并确认网盘允许本站访问。" :
            error.problem === "missing" ? "找不到这个地址，请检查网盘地址。" :
            error.problem === "busy" ? "网盘限制了请求次数，请稍后重试。" : undefined))
      } else setError(t("网盘读写不正常，没有开启同步。"))
    } finally { if (!controller.signal.aborted) setWorking(false) }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (working) return
    if (!found) {
      const url = custom && driveUrl(address)
      if (custom && !url) return setError(t("请填写以 https:// 开头的完整地址。"))
      if (!user.trim() || !password) return setError(t("请填写网盘账号和应用密码。"))
      const drive: Drive = { user: user.trim(), password, ...url ? { url } : { server: kind } }
      return void run(async signal => setFound({ drive, vault: await connect(drive, signal) }))
    }
    if (!found.vault && secret.length < shortest) return setError(t("同步密码至少 {n} 个字符。", { n: shortest }))
    if (!found.vault && secret !== again) return setError(t("两次输入的同步密码不一样。"))
    void run(async signal => {
      await enable(account, kind, found.drive, found.vault, secret, signal)
      onClose()
    })
  }

  const field = "grid gap-1.5 [&>span]:text-sm"
  const secretField = { type: "password", autoComplete: "new-password", readOnly: working, className: "h-9" } as const
  return (
    <form className="grid gap-3" onSubmit={submit} onChange={() => setError("")}>
      {!found ? <>
        <div className="-my-4">
          <Choice label={t("网盘")} value={kind} choices={names} onChange={value => { setKind(value); setError("") }} />
        </div>
        <p className="text-muted-foreground text-sm leading-5">
          {custom ? t("数据由你的浏览器直接发送到网盘，不经过本站。") :
            t("这个网盘不允许网页直接连接，数据会经本站转发。对话和文件已在你的浏览器中加密，网盘账号和应用密码随请求一起经过。本站只转发，不存储这些内容，也不记录日志。")}
        </p>
        {(custom || kind === jianguoyun) && <p className="text-muted-foreground text-sm leading-5">
          {custom ? localLabel(custom.help).replace("{origin}", location.origin) :
            t("应用密码在坚果云网页版「账户信息 → 安全选项」里生成，不是登录密码。免费版每 30 分钟最多 600 次请求，单个文件不超过 500 MB，每月流量也有上限。")}
          <a href={guide} target="_blank" rel="noreferrer" className="ml-1 underline underline-offset-2">{t("查看设置步骤")}</a>
        </p>}
        {(custom || kind === jianguoyun) && <label className={field}>
          <span>{t("网盘地址")}</span>
          <Input type="url" className="h-9" spellCheck={false} autoComplete="off" readOnly={working || !custom} placeholder={custom?.address}
            value={custom ? address : "https://dav.jianguoyun.com/dav/"} onChange={event => setAddress(event.target.value)} />
        </label>}
        <label className={field}>
          <span>{t("网盘账号")}</span>
          <Input className="h-9" spellCheck={false} autoCapitalize="none" autoComplete="off" readOnly={working}
            value={user} onChange={event => setUser(event.target.value)} />
        </label>
        <label className={field}>
          <span>{t("应用密码")}</span>
          <Input {...secretField} value={password} onChange={event => setPassword(event.target.value)} />
        </label>
        <p className="text-muted-foreground text-xs leading-5">{t("网盘地址、账号和应用密码保存在本机，停用同步或清空本机记录时删除。")}</p>
      </> : <>
        <p className="text-sm leading-5">
          {found.vault ? t("网盘里已有同步数据，请输入当时设置的同步密码。") : t("连接成功。请设置一个同步密码，用来加密上传的内容。")}
        </p>
        <label className={field}>
          <span>{t("同步密码")}</span>
          <Input {...secretField} autoFocus value={secret} onChange={event => setSecret(event.target.value)} />
        </label>
        {!found.vault && <label className={field}>
          <span>{t("再次输入同步密码")}</span>
          <Input {...secretField} value={again} onChange={event => setAgain(event.target.value)} />
        </label>}
        <p className="text-muted-foreground text-xs leading-5">
          {t("本站不保存同步密码，忘记后无法找回，网盘里的数据也打不开，但本机记录不受影响。其他设备要填写同一个密码。")}
          {found.vault && t("忘记密码时，可以在网盘里删除 NewChat-ui 文件夹，再重新设置。")}
        </p>
      </>}
      {error && <p role="alert" className="text-destructive text-sm wrap-anywhere">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="lg" disabled={working}>
          {found ? working ? t("正在开启…") : t("开启同步") : working ? t("正在连接…") : t("测试连接")}
        </Button>
        <Button type="button" variant="outline" size="lg" onClick={onClose}>{t("取消")}</Button>
      </div>
    </form>
  )
}

function StopDialog({ account, drive, onClose }: { account: string; drive: Drive; onClose(): void }) {
  const t = useT()
  const [erase, setErase] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  async function submit() {
    setWorking(true)
    setError("")
    try {
      await disable(account, drive, erase)
      onClose()
    } catch (error) {
      setError(error instanceof DavError ? reason({ problem: error.problem, status: error.status, detail: error.message }) :
        t("操作未完成，请检查浏览器存储权限后重试。"))
      setWorking(false)
    }
  }
  return (
    <AlertDialog open onOpenChange={open => { if (!open && !working) onClose() }}>
      <AlertDialogContent className="w-[calc(100%-2rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("停用同步？")}</AlertDialogTitle>
          <AlertDialogDescription>{t("网盘地址、账号和应用密码会从本机删除，本机记录保留。")}</AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex items-center justify-between gap-2 text-sm">
          {t("同时删除网盘里的同步数据")}
          <Switch checked={erase} onCheckedChange={setErase} disabled={working} />
        </label>
        {erase && <p className="text-muted-foreground text-sm">{t("其他设备也会停止同步，它们的本机记录保留。")}</p>}
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={working}>{t("取消")}</AlertDialogCancel>
          <Button variant={erase ? "destructive" : "default"} disabled={working} onClick={submit}>
            {working ? t("处理中…") : erase ? t("停用并删除") : t("停用")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// 「2 分钟前」这样的说法由浏览器给出，随界面语言变化。
function useAgo(time = 0) {
  const t = useT()
  const language = useLanguage()
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const minutes = Math.floor((Math.max(now, time) - time) / 60_000)
  if (minutes < 1) return t("刚刚")
  const format = new Intl.RelativeTimeFormat(language, { numeric: "always" })
  return minutes < 60 ? format.format(-minutes, "minute") : minutes < 1440 ? format.format(-Math.floor(minutes / 60), "hour")
    : format.format(-Math.floor(minutes / 1440), "day")
}

function SyncStatus({ status, running }: { status: Status; running?: { done: number; total: number } }) {
  const t = useT()
  const ago = useAgo(status.done)
  if (running) {
    return <p role="status" className="text-muted-foreground text-sm">
      {t("正在同步…")}{running.total > 0 && " " + running.done + "/" + running.total}
    </p>
  }
  if (status.failure) return <p role="alert" className="text-destructive text-sm wrap-anywhere">{reason(status.failure)}</p>
  return <p role="status" className="text-muted-foreground text-sm">
    {status.done ? t("已同步 · {time}", { time: ago }) : t("等待同步")}
    {!!status.skipped && <span className="block">
      {status.storage ? localLabel(status.storage) : t("有 {n} 项没能同步，下次再试。", { n: status.skipped })}
    </span>}
  </p>
}

function Enabled({ account, config, status, running }: { account: string; config: Config; status: Status; running?: { done: number; total: number } }) {
  const t = useT()
  const [stopping, setStopping] = useState(false)
  const [originals, setOn] = useState<boolean>()
  const [failed, setFailed] = useState(false)
  // 其他设备也能改这一项，同步完再读一次。
  useEffect(() => { void originalsOn(account).then(setOn, () => setFailed(true)) }, [account, status.done])

  async function change(on: boolean) {
    setOn(on)
    setFailed(false)
    try { await navigator.locks.request(syncLock(account), () => setOriginals(account, on)) } catch {
      setOn(!on)
      setFailed(true)
    }
  }
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="grid min-w-0 gap-1">
        <span className="truncate">{choices(t)[config.kind] ?? t("网盘")}</span>
        <SyncStatus status={status} running={running} />
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="lg" disabled={!!running} onClick={syncNow}>{t("立即同步")}</Button>
        <Button variant="outline" size="lg" onClick={() => setStopping(true)}>{t("停用")}</Button>
      </div>
    </div>
    <label className="flex items-center justify-between gap-2">
      {t("同时同步原始文件")}
      <Switch checked={!!originals} onCheckedChange={change} disabled={originals === undefined || !!running} />
    </label>
    <p className="text-muted-foreground text-xs leading-5">{t("打开后会上传资料库里的原件，所有设备一起生效，占用的空间和流量较多。")}</p>
    {failed && <p role="alert" className="text-destructive text-sm">{t("设置保存失败，请检查本机存储权限和可用空间。")}</p>}
    {stopping && <StopDialog account={account} drive={config.drive} onClose={() => setStopping(false)} />}
  </>
}

export default function SyncSettings({ account, busy }: { account: string; busy: boolean }) {
  const t = useT()
  const { ready, config, status, running } = useSync()
  const [editing, setEditing] = useState(false)
  const supported = syncSupported()
  if (!site.syncCustom && !site.syncServers.length) return null
  return (
    <section className="grid gap-3 border-b py-4" aria-label={t("同步")}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t("同步")}</h3>
        {!config && !editing && <Button variant="outline" size="lg" className="rounded-full px-4" disabled={busy || !ready || !supported}
          onClick={() => setEditing(true)}>{t("设置同步")}</Button>}
      </div>
      {config ? <Enabled account={account} config={config} status={status} running={running} /> : <>
        <p className="text-muted-foreground text-sm leading-5">
          {supported ? t("用你自己的网盘在多台设备之间同步对话、项目、页面和记忆。内容先在浏览器中加密，再上传到网盘。") :
            t("当前浏览器版本较旧，不支持同步。请更新浏览器后再设置。")}
        </p>
        {editing && <Setup account={account} onClose={() => setEditing(false)} />}
      </>}
    </section>
  )
}
