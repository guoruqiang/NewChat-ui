import { useT } from "@/i18n"
import { Suspense, useRef, useState, type ReactNode } from "react"
import { lazyPart } from "@/lib/lazy"
import {
  BookOpenIcon, CircleUserRoundIcon, KeyboardIcon, LifeBuoyIcon, LogOutIcon,
  SettingsIcon, SmileIcon, WalletIcon,
} from "lucide-react"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { site } from "@/config/site"
import { useSettings } from "@/components/layout/settings-context"
import { useIsMobile } from "@/hooks/use-mobile"
import { getSession } from "@/lib/api/session"
import { cn } from "@/lib/utils"
import type { Session } from "@/lib/types"
import { BalanceItem, BalanceSummary } from "./balance"

type Panel = "个人资料" | "使用指南" | "键盘快捷键" | "退出登录"

const HistoryConfirmation = lazyPart(() => import("./history-confirmation"))
const AccountDetails = lazyPart(() => import("./account-details"))

function AccountIdentity({ username, summary, collapsed, compact }: {
  username?: string
  summary: ReactNode
  collapsed?: boolean
  compact?: boolean
}) {
  const t = useT()
  return (
    <>
      <Avatar aria-hidden className={cn("after:hidden", compact ? "size-5" : "size-6")}>
        <AvatarFallback className="bg-[#ff927d] text-[11px] font-medium text-[#44201a]">
          {username ? Array.from(username)[0].toUpperCase() : t("我")}
        </AvatarFallback>
      </Avatar>
      {!collapsed && (
        <span className="flex min-w-0 flex-col text-left font-normal">
          <span className="truncate text-sm leading-5" title={username}>{username ?? t("我的账户")}</span>
          <span className="text-muted-foreground truncate text-xs leading-4 tabular-nums">{summary}</span>
        </span>
      )}
    </>
  )
}

function SignedInMenu({ session, collapsed }: { session: Session; collapsed: boolean }) {
  const t = useT()
  const settings = useSettings()
  const trigger = useRef<HTMLButtonElement>(null)
  const mobile = useIsMobile()
  const [panel, setPanel] = useState<Panel>()
  if (!settings) throw new Error("账户菜单缺少设置入口。")
  const { balance } = settings
  const username = session.profile?.preferred_username ?? session.profile?.name
  const summary = <BalanceSummary amounts={balance.amounts} loading={balance.loading} />

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          aria-label={t("账户菜单")}
          render={
            <Button
              variant="ghost"
              className={cn(
                "mx-2 mb-2 shrink-0 justify-start overflow-hidden rounded-xl font-normal",
                collapsed ? "size-8 p-1" : "h-12 gap-2 px-2",
              )}
            />
          }
        >
          <AccountIdentity username={username} summary={summary} collapsed={collapsed} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label={t("账户菜单")}
          side="top"
          align="start"
          sideOffset={4}
          className="w-[324px] max-w-[calc(100vw-1rem)] rounded-2xl p-2.5 shadow-lg ring-foreground/8 [&_[role=menuitem]]:min-h-9 [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-2.5 [&_svg]:stroke-[1.75] [&_.lucide-chevron-right]:size-3.5 [&_.lucide-chevron-right]:text-muted-foreground"
        >
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="py-1.5">
              <AccountIdentity username={username} summary={summary} compact />
              <span className="sr-only">{t("查看额度")}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              aria-label={t("账户额度")}
              side={mobile ? "top" : "right"}
              sideOffset={6}
              alignOffset={0}
              className="w-72 max-w-[calc(100vw-2rem)] rounded-xl p-1.5"
            >
              <BalanceItem {...balance} />
              {site.consoleUrl && session.apiBase === site.apiBase && (
                <DropdownMenuItem className="min-h-9 gap-2 px-3" render={<a href={site.consoleUrl} target="_blank" rel="noopener noreferrer" />}>
                  <WalletIcon />{t("去控制台充值")}
                </DropdownMenuItem>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator className="mx-2 my-2" />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => settings.open({ category: "personalization", finalFocus: trigger })}>
              <SmileIcon />{t("个性化")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setPanel("个人资料")}>
              <CircleUserRoundIcon />{t("个人资料")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => settings.open({ category: "general", finalFocus: trigger })}>
              <SettingsIcon />{t("设置")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator className="mx-2 my-2" />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><LifeBuoyIcon />{t("帮助")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent side={mobile ? "top" : "right"} sideOffset={6} alignOffset={0}
              className="min-w-40 rounded-xl p-1.5 [&_[role=menuitem]]:min-h-9 [&_[role=menuitem]]:gap-2">
              <DropdownMenuItem onClick={() => setPanel("使用指南")}><BookOpenIcon />{t("使用指南")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPanel("键盘快捷键")}><KeyboardIcon />{t("键盘快捷键")}</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onClick={() => setPanel("退出登录")}><LogOutIcon />{t("退出登录")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {panel && (
        <Suspense fallback={null}>
          {panel === "退出登录" ? (
            <HistoryConfirmation action="logout" accountId={session.accountId} onClose={() => setPanel(undefined)} />
          ) : (
            <AccountDetails section={panel} apiBase={session.apiBase} profile={session.profile}
              finalFocus={trigger} onClose={() => setPanel(undefined)} />
          )}
        </Suspense>
      )}
    </>
  )
}

export function AccountMenu({ collapsed = false }: { collapsed?: boolean }) {
  const session = getSession()
  return session ? <SignedInMenu key={session.accountId} session={session} collapsed={collapsed} /> : null
}
