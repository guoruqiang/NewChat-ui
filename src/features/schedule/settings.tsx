import { useContext, useEffect, useId, useState } from "react"
import { useAui, useAuiState } from "@assistant-ui/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { localLabel, useLanguage, useT } from "@/i18n"
import { modelEffort, useCurrentModel, useEffort, useFeature } from "@/lib/chat-options"
import { getSession } from "@/lib/api/session"
import { cn } from "@/lib/utils"
import { readBranch } from "@/features/export/use-export-markdown"
import { redactCredentials } from "@/runtime/tasks/redact"
import { nextTime, parseSchedules, readSchedules, saveSchedules, ScheduleContext, useSchedules, validSchedule, type Schedule } from "./runner"

export function ScheduleDialog({ threadId, onClose }: { threadId: string; onClose(): void }) {
  const t = useT()
  const aui = useAui()
  const session = getSession()!
  const model = useCurrentModel()
  const effort = modelEffort(model, useEffort().effort)
  const [prompt, setPrompt] = useState<string>()
  const [daily, setDaily] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    void readBranch(aui, threadId).then(messages => {
      setPrompt(messages.findLast(m => m.message.role === "user")?.body ?? "")
    }, () => setError(t("无法读取对话。")))
  }, [aui, threadId, t])
  return <Dialog open onOpenChange={open => !open && onClose()}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogTitle>{t("定时检查")}</DialogTitle>
      {prompt !== undefined && <Schedules threadId={threadId} />}
      {navigator.locks && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault()
        if (!model || !prompt?.trim()) return
        const data = new FormData(event.currentTarget)
        const schedule = {
          id: crypto.randomUUID(), threadId, prompt: redactCredentials(prompt.trim(), session.apiKey),
          ...(daily ? { at: String(data.get("at")) } : { every: Number(data.get("every")) }),
          model: model.id, effort: effort?.id ?? "low", paused: false, lastRun: Date.now(), missed: 0,
        }
        if (!validSchedule(schedule)) return setError(t("请检查提问和运行时间。"))
        try {
          saveSchedules(session.accountId, [...readSchedules(session.accountId), schedule])
          onClose()
        } catch { setError(t("设置保存失败，请检查本机存储权限和可用空间。")) }
      }}>
        <label className="grid gap-1.5">{t("提问")}
          <textarea required className="rounded-xl border p-3" rows={3} disabled={prompt === undefined} value={prompt ?? ""}
            onChange={e => setPrompt(e.target.value)} />
        </label>
        <div className="flex items-end gap-3">
          <select className="bg-background h-9 rounded-lg border px-2" aria-label={t("运行方式")}
            value={daily ? "at" : "every"} onChange={e => setDaily(e.target.value === "at")}>
            <option value="every">{t("按间隔")}</option><option value="at">{t("每日")}</option>
          </select>
          <label className="grid grow gap-1.5">
            {daily ? t("每日时间") : t("间隔分钟数（至少 15）")}
            {daily ? <Input key="at" required name="at" type="time" defaultValue="09:00" /> :
              <Input key="every" required name="every" type="number" min="15" defaultValue="15" />}
          </label>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground truncate">{model?.label}{effort && " · " + localLabel(effort.name)}</span>
          <Button disabled={!model || !prompt?.trim()} type="submit">{t("保存")}</Button>
        </div>
      </form>}
      {error && <p role="alert">{error}</p>}
    </DialogContent>
  </Dialog>
}

export default function Schedules({ threadId }: { threadId?: string }) {
  const t = useT()
  const language = useLanguage()
  const [enabled] = useFeature("schedule")
  const threads = useContext(ScheduleContext)!
  const items = useAuiState(s => s.threads.threadItems)
  const account = getSession()!.accountId
  const card = useId()
  const raw = useSchedules(account)
  const [error, setError] = useState("")
  let rows: Schedule[] = []
  let damaged = false
  try { rows = parseSchedules(raw, true).filter(s => !threadId || s.threadId === threadId) }
  catch { damaged = true }
  async function change(item: Schedule, action: "run" | "toggle" | "delete") {
    setError("")
    try {
      if (action === "run") {
        const { runCheck } = await import("./run")
        if (!await runCheck(account, threads, item, true)) setError(t("对话暂不可用或正在运行。"))
        return
      }
      const list = readSchedules(account)
      saveSchedules(account, action === "delete" ? list.filter(s => s.id !== item.id) :
        list.map(s => s.id === item.id ? { ...s, paused: !s.paused, lastRun: Date.now() } : s))
    } catch { setError(t("操作未完成，请检查浏览器存储权限后重试。")) }
  }
  return <div className="flex flex-col gap-3 py-2 text-sm">
    <p className="text-muted-foreground">{t("仅在本页面打开时运行")}</p>
    {!navigator.locks && <p role="alert">{t("当前浏览器不支持定时检查。")}</p>}
    {!enabled && <p>{t("已停用")}</p>}
    {damaged && <p role="alert">{t("定时检查记录已损坏，未执行或覆盖。")}</p>}
    {!damaged && !threadId && !rows.length && <p>{t("暂无定时检查")}</p>}
    {rows.map((item, index) => {
      const id = card + index
      const details = id + " " + id + "-status"
      const thread = items.find(s => s.remoteId === item.threadId)
      const hidden = !thread || !!thread.custom?.locked
      const active = !item.paused && !hidden && enabled && !!navigator.locks
      return <div data-slot="schedule-card" key={item.id} className="flex w-full flex-col gap-3 rounded-2xl border p-4">
        <div className="flex items-center gap-2.5">
          <div id={id} className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13.5px] font-medium">
              {hidden ? t("已锁定的对话") : thread.title || t("未命名对话")}
            </span>
            {!hidden && <span className="wrap-anywhere">{item.prompt}</span>}
            <span className="text-muted-foreground">{item.every ? t("每 {n} 分钟", { n: item.every }) : t("每天 {time}", { time: item.at! })}</span>
          </div>
          {!hidden && <button type="button" role="switch" aria-describedby={details} aria-checked={active} disabled={!enabled || !navigator.locks}
            aria-label={active ? t("暂停") : t("恢复")} onClick={() => void change(item, "toggle")}
            className={cn("flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200",
              active ? "bg-foreground/80" : "bg-foreground/15")}>
            <span className={cn("bg-background size-4 rounded-full transition-transform duration-200 motion-reduce:transition-none",
              active && "translate-x-4")} />
          </button>}
        </div>
        <div id={id + "-status"} className="bg-muted flex flex-wrap items-baseline gap-2 rounded-xl px-3 py-2">
          <span className="text-muted-foreground">{t("下次运行")}</span>
          <span className="text-foreground/80 text-[13px]">{active ? new Date(nextTime(item)).toLocaleString(language) : t("已暂停")}</span>
        </div>
        {item.missed > 0 && <p>{t("页面关闭期间错过 {n} 次", { n: item.missed })}</p>}
        <div className="flex justify-end gap-2">
          {!hidden && <Button variant="outline" aria-describedby={details} disabled={!enabled || !navigator.locks || thread.isRunning}
            onClick={() => void change(item, "run")}>{t("立即运行")}</Button>}
          <Button variant="ghost" aria-describedby={details} onClick={() => void change(item, "delete")}>{t("删除")}</Button>
        </div>
      </div>
    })}
    {error && <p role="alert">{error}</p>}
  </div>
}
