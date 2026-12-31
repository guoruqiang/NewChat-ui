import { setLanguage, useLanguage, useT, type Language } from "@/i18n"
import { Suspense, useRef, useState } from "react"
import { lazyPart } from "@/lib/lazy"
import {
  ClockIcon, BrainIcon, ChartColumnIcon, BoxesIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CircleUserRoundIcon,
  DatabaseIcon, InfoIcon, MessageSquareIcon, SettingsIcon, XIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ProfileFields } from "@/features/account/account-details"
import { QuotaSetting } from "@/features/account/balance"
import HistoryConfirmation from "@/features/account/history-confirmation"
import type { useBalance } from "@/features/account/use-balance"
import { AssistantPicker } from "@/features/assistants/assistant-picker"
import { ApiKeyForm } from "@/features/auth/api-key-dialog"
import { OAuthKeyPicker } from "@/features/auth/oauth-key-picker"
import { siteFeature, useFeature, useMemoryMode, useSendWhileRunning } from "@/lib/chat-options"
import { getSession } from "@/lib/api/session"
import { setNotificationFailed, useNotificationFailed } from "@/features/attention/store"
import type { Session } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useChatHistory } from "@/runtime/use-chat-history"
import { categories, type SettingsCategory, type SettingsRequest } from "./settings-context"
import { setTheme, useThemePreference } from "./theme"

const ModelManager = lazyPart(() => import("@/features/models/model-manager"))
const DataSettings = lazyPart(() => import("./data-settings"))
const StorageRow = lazyPart(() => import("./library").then(m => ({ default: m.StorageRow })))
const Memories = lazyPart(() => import("@/features/memory/settings"))
const Schedules = lazyPart(() => import("@/features/schedule/settings"))
const Usage = lazyPart(() => import("@/features/usage/settings"))
const AboutSettings = lazyPart(() => import("./about-settings"))

const icons = {
  general: SettingsIcon, account: CircleUserRoundIcon, models: BoxesIcon, chat: MessageSquareIcon,
  personalization: BrainIcon, usage: ChartColumnIcon, schedule: ClockIcon, data: DatabaseIcon, about: InfoIcon,
}

function Choice({ label, value, choices, onChange }: {
  label: string
  value: string
  choices: Record<string, string>
  onChange(value: string): void
}) {
  const t = useT()
  return (
    <div className="flex items-center justify-between gap-2 py-4">
      <span className="font-medium">{label}</span>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("{label}，{value}", { label, value: choices[value] })}
          render={<Button variant="outline" size="lg" className="rounded-full px-4" />}
        >
          {choices[value]} <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-32 rounded-xl">
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {Object.entries(choices).map(([id, text]) => (
              <DropdownMenuRadioItem closeOnClick key={id} value={id} className="min-h-9 px-3">{text}</DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function NotificationSetting() {
  const t = useT()
  const [notify, setNotify] = useFeature("notify")
  const [permission, setPermission] = useState(Notification.permission)
  const failed = useNotificationFailed()
  async function change(value: string) {
    setNotificationFailed(false)
    if (value === "off") return setNotify(false)
    const session = getSession()
    let result = Notification.permission
    if (result === "default") {
      try { result = await Notification.requestPermission() }
      catch {
        if (session === getSession()) setNotificationFailed(true)
        return
      }
    }
    if (session !== getSession()) return
    setPermission(result)
    setNotify(result === "granted")
  }
  if (permission === "denied") return <p className="text-muted-foreground py-4">{t("浏览器已拒绝通知")}</p>
  return <>
    <Choice label={t("通知")} value={notify && permission === "granted" ? "on" : "off"}
      choices={{ on: t("开启"), off: t("停用") }} onChange={change} />
    {failed && <p role="alert" className="py-3 text-sm">{t("浏览器通知暂不可用，仍可在铃铛中查看提醒。")}</p>}
  </>
}

function MemoryChoice() {
  const t = useT()
  const [mode, setMode] = useMemoryMode()
  return <div>
    <Choice label={t("记忆")} value={mode} choices={{ on: t("开启"), manual: t("仅手动管理"), off: t("停用") }} onChange={setMode} />
    <p className="text-muted-foreground pb-3 text-sm">{t(mode === "manual" ? "只使用下面保存的记忆，不会自动提取，也不多调用模型。" :
      "开启后每轮会多调用一次模型，消耗额度。")}</p>
  </div>
}

function GeneralSettings() {
  const theme = useThemePreference()
  const [sending, setSending] = useSendWhileRunning()
  const [pages, setPages] = useFeature("pages")
  const [schedule, setSchedule] = useFeature("schedule")
  const [scheduleError, setScheduleError] = useState(false)
  const [runCode, setRunCode] = useFeature("runCode")
  const [widgets, setWidgets] = useFeature("widgets")
  const [imagePreview, setImagePreview] = useFeature("imagePreview")
  const [autoOpen, setAutoOpen] = useFeature("autoOpen")
  const [summary, setSummary] = useFeature("summary")
  const [statusAsk, setStatusAsk] = useFeature("statusAsk")
  const [suggestions, setSuggestions] = useFeature("suggestions")
  const [unified, setUnified] = useFeature("unified")
  const [work, setWork] = useFeature("work")
  const [code, setCode] = useFeature("code")
  const [office, setOffice] = useFeature("office")
  const [agents, setAgents] = useFeature("agents")
  const language = useLanguage()
  const t = useT()
  const [failed, setFailed] = useState(false)
  return (
    <div className="divide-y">
      <Choice label={t("主题")} value={theme} onChange={setTheme}
        choices={{ system: t("跟随系统"), light: t("浅色"), dark: t("深色") }} />
      <Choice label={t("语言")} value={language}
        choices={{ "zh-CN": "简体中文", en: "English" }}
        onChange={value => void setLanguage(value as Language).then(ok => setFailed(!ok))} />
      {failed && <p role="alert">{t("无法加载英文，请稍后重试。")}</p>}
      {siteFeature("notify") && "Notification" in window && <NotificationSetting />}
      {siteFeature("unified") && siteFeature("work") && <Choice label={t("聊天与工作合并")} value={unified ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setUnified(value === "on")} />}
      {siteFeature("work") && <Choice label={t("工作模式")} value={work ? "on" : "off"} choices={{ on: t("开启"), off: t("停用") }}
        onChange={value => setWork(value === "on")} />}
      {siteFeature("code") && <Choice label={t("编程模式")} value={code ? "on" : "off"} choices={{ on: t("开启"), off: t("停用") }}
        onChange={value => setCode(value === "on")} />}
      {siteFeature("agents") && <Choice label={t("子智能体")} value={agents ? "on" : "off"} choices={{ on: t("开启"), off: t("停用") }}
        onChange={value => setAgents(value === "on")} />}
      {siteFeature("office") && <Choice label={t("办公文件导出")} value={office ? "on" : "off"} choices={{ on: t("开启"), off: t("停用") }}
        onChange={value => setOffice(value === "on")} />}
      {(siteFeature("work") || siteFeature("code")) && <Choice label={t("运行中发送")} value={sending}
        choices={{ supplement: t("补充当前任务"), queue: t("排队作为下一问") }} onChange={setSending} />}
      {siteFeature("pages") && <Choice label={t("页面")} value={pages ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setPages(value === "on")} />}
      {siteFeature("schedule") && <Choice label={t("定时检查")} value={schedule ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => {
          try { setSchedule(value === "on"); setScheduleError(false) } catch { setScheduleError(true) }
        }} />}
      {scheduleError && <p role="alert">{t("设置保存失败，请检查本机存储权限和可用空间。")}</p>}
      {siteFeature("runCode") && <Choice label={t("在浏览器中运行代码")} value={runCode ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setRunCode(value === "on")} />}
      {siteFeature("widgets") && <Choice label={t("图表和交互小工具")} value={widgets ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setWidgets(value === "on")} />}
      {siteFeature("imagePreview") && <Choice label={t("生成时预览图像")} value={imagePreview ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setImagePreview(value === "on")} />}
      {siteFeature("autoOpen") && <Choice label={t("自动打开成果")} value={autoOpen ? "on" : "off"}
        choices={{ on: t("开启"), off: t("停用") }} onChange={value => setAutoOpen(value === "on")} />}
      {siteFeature("summary") && <div>
        <Choice label={t("对话摘要")} value={summary ? "on" : "off"}
          choices={{ on: t("开启"), off: t("停用") }} onChange={value => setSummary(value === "on")} />
        <p className="text-muted-foreground pb-3 text-sm">{t("每次生成或刷新摘要会额外调用一次模型，消耗额度。")}</p>
      </div>}
      {siteFeature("statusAsk") && <div>
        <Choice label={t("进度询问")} value={statusAsk ? "on" : "off"}
          choices={{ on: t("开启"), off: t("停用") }} onChange={value => setStatusAsk(value === "on")} />
        <p className="text-muted-foreground pb-3 text-sm">{t("每次询问进度会额外调用一次模型，消耗额度。")}</p>
      </div>}
      {siteFeature("suggestions") && <div>
        <Choice label={t("追问建议")} value={suggestions ? "on" : "off"}
          choices={{ on: t("开启"), off: t("停用") }} onChange={value => setSuggestions(value === "on")} />
        <p className="text-muted-foreground pb-3 text-sm">{t("开启后每轮会多调用一次模型，消耗额度。")}</p>
      </div>}
      {siteFeature("agents") && <p className="text-muted-foreground py-3 text-sm">{t("允许分工时，每个子智能体都会单独调用模型，最多同时运行 3 个。")}</p>}
      {siteFeature("work") && <p className="text-muted-foreground py-3 text-sm">{t("工作模式可多次调用模型，会额外消耗额度。关闭后，后续消息使用普通聊天。")}</p>}
    </div>
  )
}

type SettingsProps = {
  session: Session
  request: SettingsRequest
  balance: ReturnType<typeof useBalance>
  onClose(): void
}

function AccountSettings({ session, balance, onClose, busy }: Omit<SettingsProps, "request"> & { busy: boolean }) {
  const t = useT()
  return (
    <div className="min-w-0 divide-y">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 py-4 text-right wrap-anywhere [&_dt]:text-muted-foreground [&_dt]:text-left">
        <dt>{t("登录状态")}</dt><dd>{session.keyId ? t("已登录 · OAuth") : t("已登录")}</dd>
        {session.profile && <ProfileFields profile={session.profile} />}
      </dl>
      <div className="grid gap-2 py-3">
        <QuotaSetting account {...balance} />
        <QuotaSetting {...balance} />
      </div>
      <KeySetting session={session} busy={busy} onClose={onClose} />
    </div>
  )
}

// 默认收起，点「更换 API 密钥」才展开输入框，避免 OAuth 用户误改。
function KeySetting({ session, busy, onClose }: { session: Session; busy: boolean; onClose(): void }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  // 取消后焦点回到展开按钮，键盘用户不会丢失位置。
  const [cancelled, setCancelled] = useState(false)
  if (editing) {
    return (
      <div className="py-4">
        <ApiKeyForm currentBase={session.apiBase} busy={busy} onClose={onClose}
          onCancel={() => { setEditing(false); setCancelled(true) }} />
      </div>
    )
  }
  return (
    <>
      <OAuthKeyPicker key={session.keyId} session={session} busy={busy} />
      <div className="flex items-center justify-between gap-2 py-4">
        <span className="font-medium">{t("API 密钥")}</span>
        <Button variant="outline" size="lg" className="rounded-full px-4" disabled={busy} autoFocus={cancelled}
          onClick={() => setEditing(true)}>
          {t("更换 API 密钥")}
        </Button>
      </div>
    </>
  )
}

export default function SettingsDialog({ session, request, balance, onClose }: SettingsProps) {
  const t = useT()
  const history = useChatHistory(session.accountId)
  const first = request.category === "assistants" ? "personalization" : request.category
  const [category, setCategory] = useState<SettingsCategory>(first)
  const [visited, setVisited] = useState<SettingsCategory[]>([first])
  const content = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const editingChat = category === "chat" || category === "personalization"
  const [showList, setShowList] = useState(false)
  const [working, setWorking] = useState(false)
  const [clearing, setClearing] = useState(false)

  function select(next: SettingsCategory) {
    if (next !== category) content.current?.scrollTo(0, 0)
    if (!visited.includes(next)) setVisited([...visited, next])
    setCategory(next)
    setShowList(false)
  }

  const memories = category === "personalization" && <div className="mt-5 border-t first:mt-0 first:border-t-0">
    {siteFeature("memory") && <MemoryChoice />}
    <Memories session={session} />
  </div>

  if (clearing) return <HistoryConfirmation action="clear" accountId={session.accountId} onClose={onClose} />

  return (
    <Dialog open onOpenChange={open => { if (!open && !working) onClose() }}>
      <DialogContent
        ref={popup}
        tabIndex={-1}
        initialFocus={popup}
        finalFocus={request.finalFocus}
        showCloseButton={false}
        className="settings-dialog grid h-dvh max-w-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-none p-0 sm:max-w-full md:h-[min(37rem,90dvh)] md:max-w-[min(50rem,94vw)] md:grid-cols-[12rem_minmax(0,1fr)] md:rounded-2xl"
      >
        <DialogTitle className="sr-only">{t("设置")}</DialogTitle>
        <DialogDescription className="sr-only">{t("管理通用外观、账户、模型、对话、助手和本机数据。")}</DialogDescription>
        <div className={cn("min-h-0 flex-col gap-1 overflow-y-auto p-3 md:flex md:bg-muted/50", showList ? "flex" : "hidden")}>
          <div aria-hidden className="flex h-11 shrink-0 items-center px-3 text-lg font-semibold">{t("设置")}</div>
          <nav aria-label={t("设置分类")} className="flex flex-col gap-1">
            {(Object.keys(categories) as SettingsCategory[]).map(name => {
              if (name === "schedule" && !siteFeature("schedule")) return null
              const label = categories[name]
              const Icon = icons[name]
              return (
                <Button key={name} variant="ghost" aria-current={name === category ? "page" : undefined}
                  disabled={working} onClick={() => select(name)}
                  className="h-12 justify-start gap-3 rounded-xl px-3 font-normal aria-[current=page]:bg-black/[0.07] md:h-10 dark:aria-[current=page]:bg-white/10">
                  <Icon className="size-[18px] stroke-[1.75]" />{t(label)}
                  <ChevronRightIcon className="text-muted-foreground ml-auto md:hidden" />
                </Button>
              )
            })}
          </nav>
        </div>
        <div className={cn("min-h-0 min-w-0 flex-col px-5 md:flex md:px-7", showList ? "hidden" : "flex")}>
          <div className="relative flex h-16 shrink-0 items-center justify-center border-b md:justify-start">
            <Button variant="ghost" size="lg" aria-label={t("返回设置分类")} disabled={working}
              className="absolute -left-3 gap-0.5 rounded-full font-normal md:hidden" onClick={() => setShowList(true)}>
              <ChevronLeftIcon className="size-5" />{t("分类")}
            </Button>
            <h2 className="text-lg font-semibold">{t(categories[category])}</h2>
          </div>
          <div ref={content} role="region" aria-label={t(categories[category])}
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-5">
            <Suspense fallback={<p role="status" className="text-muted-foreground py-4">{t("正在加载设置…")}</p>}>
              {category === "general" && <GeneralSettings />}
              {category === "account" && (
                <AccountSettings session={session} balance={balance} busy={history.busy} onClose={onClose} />
              )}
              {/* 表单首次打开才加载，切换分类时保留未保存的编辑。 */}
              {visited.includes("models") && (
                <div hidden={category !== "models"}><ModelManager key={session.keyId} session={session} /></div>
              )}
              {request.memory && memories}
              {(visited.includes("chat") || visited.includes("personalization")) && (
                <div hidden={!editingChat}>
                  <AssistantPicker onClose={onClose}
                    section={category === "chat" ? "对话设置" : request.customPrompt ? "自定义提示词" : "选择助手"} />
                </div>
              )}
              {!request.memory && memories}
              {category === "schedule" && <Schedules />}
              {category === "usage" && <Usage session={session} />}
              {category === "data" && <StorageRow account={session.accountId} busy={working} onNavigate={onClose} />}
              {category === "data" && (
                <DataSettings session={session} history={history} working={working} setWorking={setWorking}
                  onClear={() => setClearing(true)} />
              )}
              {category === "about" && <AboutSettings />}
            </Suspense>
          </div>
        </div>
        <Button variant="ghost" size="icon-lg" aria-label={t("关闭")} disabled={working} onClick={onClose}
          className="absolute top-3.5 right-4 rounded-full">
          <XIcon className="size-5" />
        </Button>
      </DialogContent>
    </Dialog>
  )
}
