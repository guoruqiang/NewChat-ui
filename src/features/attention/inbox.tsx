import { useAui } from "@assistant-ui/react"
import { useBeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu"
import { useT } from "@/i18n"
import { getAccountId } from "@/lib/api/session"
import { markRead, useNotificationFailed, type useInbox } from "./store"

export default function Inbox({ rows, onNavigate }: { rows: ReturnType<typeof useInbox>["rows"]; onNavigate?(): void }) {
  const t = useT()
  const aui = useAui()
  const begin = useBeginThreadSwitch()
  const account = getAccountId()
  const failed = useNotificationFailed()
  const labels = { input: "待你回复", running: "运行中", done: "已完成", failed: "失败" } as const
  return <DropdownMenuContent data-slot="background-inbox" className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-1 rounded-2xl p-3">
    <DropdownMenuGroup className="flex items-baseline justify-between pb-1">
      <DropdownMenuLabel className="text-foreground text-[13.5px] font-medium">{t("任务提醒")}</DropdownMenuLabel>
      <DropdownMenuItem className="text-xs" disabled={!rows.some(e => e.unread)} onClick={() => account && markRead(account)}>
        {t("全部标为已读")}
      </DropdownMenuItem>
    </DropdownMenuGroup>
    {Object.entries(labels).map(([state, label]) => {
      const group = rows.filter(e => e.state === state)
      return !!group.length && <DropdownMenuGroup key={state}>
        <DropdownMenuLabel>{t(label)}</DropdownMenuLabel>
        {group.map(row => <DropdownMenuItem key={row.id} onClick={() => {
          begin(row.id)
          aui.threads.switchToThread(row.id, { unarchive: false })
          onNavigate?.()
        }} className="flex items-center gap-2.5 rounded-xl px-1.5 py-2 text-start transition-colors">
          {row.unread && <span className="sr-only">{t("未读")}</span>}
          <span className={row.unread ? "truncate font-semibold" : "truncate"}>{row.title || t("未命名对话")}</span>
        </DropdownMenuItem>)}
      </DropdownMenuGroup>
    })}
    {!rows.length && <p className="text-muted-foreground px-2 py-3 text-sm">{t("暂无提醒")}</p>}
    {failed && <p role="alert" className="px-2 text-sm">{t("浏览器通知暂不可用，仍可在铃铛中查看提醒。")}</p>}
    <p className="text-muted-foreground px-2 pt-2 text-xs">{t("仅在本页面打开时提醒。")}</p>
  </DropdownMenuContent>
}
