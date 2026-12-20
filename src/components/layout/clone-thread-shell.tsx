import { useRef, useState, type MouseEvent, type ReactNode } from "react"
import { useAui, useAuiState } from "@assistant-ui/react"
import type { DialogRootActions } from "@base-ui/react/dialog"
import { useMediaQuery } from "@base-ui/react/unstable-use-media-query"
import { MenuIcon, MessageSquareDashedIcon, PanelLeftIcon, SearchIcon } from "lucide-react"
import {
  ThreadList,
  ThreadListActions,
  ThreadListItems,
  ThreadListRoot,
  ThreadListSearch,
} from "@/components/assistant-ui/elements/thread-list.aui"
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { AccountMenu } from "@/features/account/account-menu"
import { ApiKeyDialog } from "@/features/auth/api-key-dialog"
import { authStore } from "@/features/auth/auth-store"
import { site } from "@/config/site"
import { cn } from "@/lib/utils"
import { ApiKeyDialogContext, LoginContext } from "./login-context"
import { useTheme } from "./theme"

type CloneThreadShellProps = {
  children: ReactNode
  signedIn: boolean
  temporary?: boolean
  onTemporary?(): void
}

const sidebarKey = "new-api-chat:sidebar"

export function CloneThreadShell({ children, signedIn, temporary, onTemporary }: CloneThreadShellProps) {
  useTheme()
  const aui = useAui()
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem(sidebarKey)
    return saved ? saved !== "open" : !window.matchMedia("(min-width: 1024px)").matches
  })
  const mobile = useMediaQuery("(width < 48rem)", {})
  const drawer = useRef<DialogRootActions>(null)
  const sidebarToggle = useRef<HTMLButtonElement>(null)
  const [search, setSearch] = useState("")
  const hasThreads = useAuiState((s) => s.threads.threadIds.length > 0)
  const busy = useAuiState(s => s.thread.isRunning || !!s.composer.submission || !!s.composer.dictation || !!s.thread.speech)
  const [keyOpen, setKeyOpen] = useState(false)
  const hasLogin = site.hasLoginRedirect

  // 跨过 md 时整套抽屉直接卸载，原触发器已不可见。若设置等弹窗仍在，保留其焦点。
  function drawerFinalFocus() {
    if (document.activeElement?.closest('[data-slot="dialog-content"]')) return false
    return sidebarToggle.current?.offsetWidth ? sidebarToggle.current : true
  }

  function login() {
    if (hasLogin) authStore.redirectToLogin(aui.composer.getState().text)
    else setKeyOpen(true)
  }

  function openKeyDialog() {
    setKeyOpen(true)
  }

  function toggleSidebar() {
    localStorage.setItem(sidebarKey, sidebarCollapsed ? "open" : "closed")
    setSidebarCollapsed(!sidebarCollapsed)
  }

  function closeMobileSidebarAfterNavigation(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return
    if (event.target.closest('[data-slot="aui_thread-list-item-trigger"], [data-slot="aui_thread-list-new"], [data-close-drawer]')) {
      drawer.current?.close()
    }
  }

  return (
    <div className="chat-shell relative flex h-dvh w-full overflow-hidden">
      {!temporary && <>
        <aside
          aria-label="侧栏"
          className={cn(
            "bg-muted/30 hidden h-full shrink-0 flex-col overflow-hidden border-r transition-[width] duration-200 md:flex motion-reduce:transition-none",
            sidebarCollapsed ? "w-12" : "w-65",
          )}
        >
          <div className="flex h-12 shrink-0 items-center overflow-hidden px-2">
            {!sidebarCollapsed && <span className="mr-auto ml-2 truncate text-lg font-semibold tracking-tight">{site.name}</span>}
            {!sidebarCollapsed && hasThreads && <TooltipIconButton tooltip="搜索对话" variant="ghost"
              className="size-8" onClick={() => document.querySelector<HTMLInputElement>("aside input[type=search]")?.focus()}>
              <SearchIcon className="size-4" />
            </TooltipIconButton>}
            <TooltipIconButton
              ref={sidebarToggle}
              variant="ghost"
              size="icon"
              tooltip={sidebarCollapsed ? "显示侧栏" : "隐藏侧栏"}
              side="right"
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebar}
              className="size-8"
            >
              <PanelLeftIcon className="size-4" />
            </TooltipIconButton>
          </div>

          <ThreadListRoot
            role="navigation"
            aria-label="对话列表"
            className={cn(
              "relative flex-1 transition-[padding,width] duration-200 motion-reduce:transition-none",
              // 收起后解除滚动，避免长列表保留的滚动位置把「新对话」移出窄条。
              sidebarCollapsed ? "min-h-0 w-12 overflow-clip px-2 pt-1" : "w-65 overflow-y-auto p-3",
            )}
          >
            <ThreadListActions collapsed={sidebarCollapsed} />
            {hasThreads && (
              <div
                aria-hidden={sidebarCollapsed}
                inert={sidebarCollapsed}
                className={cn(
                  "transition-opacity duration-150",
                  sidebarCollapsed && "pointer-events-none opacity-0",
                )}
              >
                <ThreadListSearch value={search} onValueChange={setSearch} />
              </div>
            )}
            <ThreadListItems
              searchQuery={hasThreads ? search : ""}
              aria-hidden={sidebarCollapsed}
              inert={sidebarCollapsed}
              className={cn(
                "transition-[opacity,transform] duration-150",
                sidebarCollapsed ? "pointer-events-none opacity-0" : "translate-x-0 opacity-100",
              )}
            />
          </ThreadListRoot>
          {signedIn && !mobile && <AccountMenu collapsed={sidebarCollapsed} />}
        </aside>

        {mobile && <Sheet actionsRef={drawer}>
          <div className="absolute top-2 left-2 z-20 md:hidden">
            <SheetTrigger
              render={
                <Button variant="ghost" size="icon" className="bg-background/70 size-8">
                  <MenuIcon className="size-4" />
                  <span className="sr-only">打开对话列表</span>
                </Button>
              }
            />
          </div>
          <SheetContent side="left" finalFocus={drawerFinalFocus} className="flex flex-col p-0 dark:bg-sidebar">
            <SheetTitle className="flex h-12 shrink-0 items-center px-4 text-sm font-medium">{site.name}</SheetTitle>
            <div className="relative flex-1 overflow-y-auto p-3" onClick={closeMobileSidebarAfterNavigation}>
              <ThreadList onNavigate={() => drawer.current?.close()} />
            </div>
            {signedIn && <AccountMenu />}
          </SheetContent>
        </Sheet>}
      </>}

      <main className="relative min-w-0 flex-1 overflow-hidden">
        {onTemporary && (
          <Button variant="ghost" aria-label={temporary ? "退出临时聊天" : "临时聊天"}
            title={busy ? "请先结束当前操作" : temporary ? "退出后清除临时消息" : "临时聊天不写入本机历史"}
            disabled={busy} onClick={onTemporary} className="absolute top-2 right-3 z-10 h-9 rounded-full px-2">
            <MessageSquareDashedIcon className="size-[18px]" />{temporary && "退出临时聊天"}
          </Button>
        )}
        {!signedIn && (
          <Button className="absolute top-2 right-3 z-10 rounded-full px-4" onClick={login} aria-haspopup={hasLogin ? undefined : "dialog"}>
            登录
          </Button>
        )}
        <LoginContext.Provider value={login}>
          <ApiKeyDialogContext.Provider value={openKeyDialog}>{children}</ApiKeyDialogContext.Provider>
        </LoginContext.Provider>
      </main>
      {keyOpen && <ApiKeyDialog draft={aui.composer.getState().text} onClose={() => setKeyOpen(false)} />}
    </div>
  )
}
