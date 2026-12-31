import { PageContext } from "@/features/pages/context"
import { useBeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { UnlockContext, pinKey, useUnlocked } from "@/features/lock"
import { useSettings } from "./settings-context"
import { Bell } from "@/features/attention/bell"
import { useT } from "@/i18n"
import { ArtifactContext, SidePanelContext, type OpenFile } from "./artifact-context"
import { getAccountId } from "@/lib/api/session"
import { useFeature } from "@/lib/chat-options"
import type { TaskState } from "@/runtime/tasks/state"
import { Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref } from "react"
import { lazyPart } from "@/lib/lazy"
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react"
import type { DialogRootActions } from "@base-ui/react/dialog"
import { useMediaQuery } from "@base-ui/react/unstable-use-media-query"
import { MenuIcon, MessageSquareDashedIcon, PanelLeftIcon, PanelRightIcon, SearchIcon } from "lucide-react"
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
import { site } from "@/config/site"
import { cn } from "@/lib/utils"
import { LoginContext } from "./login-context"
import { useTheme } from "./theme"

type CloneThreadShellProps = {
  children: ReactNode
  signedIn: boolean
  temporary?: boolean
  ref?: Ref<() => void>
  onTemporary?(): void
  page?: string
  showPage?(id?: string): void
}

const LoginDialog = lazyPart(() => import("@/features/auth/api-key-dialog").then(m => ({ default: m.LoginDialog })))
const Pages = lazyPart(() => import("@/features/pages"))
const UnlockDialog = lazyPart(() => import("@/features/lock/pin").then(m => ({ default: m.UnlockDialog })))
const CommandPalette = lazyPart(() => import("./command-palette"))
const Library = lazyPart(() => import("./library"))
const Workspace = lazyPart(() => import("@/features/artifacts/workspace"))
const SidePanel = lazyPart(() => import("./side-panel"))
const panelKey = "new-api-chat:side-panel"
const expanded = new Set<string>()
const opened = new Set<string>()
const sidebarKey = "new-api-chat:sidebar"

export function CloneThreadShell({ children, signedIn, temporary, onTemporary, page, showPage = () => {}, ref }: CloneThreadShellProps) {
  const t = useT()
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
  const hasThreads = useAuiState(s => s.threads.threadIds.length + s.threads.archivedThreadIds.length > 0)
  const [palette, showPalette] = useState<"" | ">" | null>()
  const [pages] = useFeature("pages")
  const [answer, selectAnswer] = useState<string>()
  const viewing = pages && page !== undefined
  const [library, showLibrary] = useState(false)
  const [prompt, setPrompt] = useState<string>()
  const begin = useBeginThreadSwitch()
  const settings = useSettings()
  const unlocked = useUnlocked()
  const hidden = useAuiState(s => !!s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.locked) && !unlocked
  useLayoutEffect(() => {
    if (hidden) {
      begin(aui.threads.getState().newThreadId)
      aui.threads.switchToNewThread()
    }
  }, [hidden, aui, begin])
  useEffect(() => {
    if (!signedIn || temporary) return
    function command(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (event.shiftKey ? key !== "p" : key !== "k") return
      if (document.querySelector('[role="dialog"][data-open]:not([data-palette])')) return
      event.preventDefault()
      showPalette(event.shiftKey ? ">" : "")
    }
    window.addEventListener("keydown", command)
    return () => window.removeEventListener("keydown", command)
  }, [signedIn, temporary])
  const busy = useAuiState(s => s.thread.isRunning || !!s.composer.submission || !!s.composer.dictation || !!s.thread.speech)
  const [loginOpen, setLoginOpen] = useState(false)
  const account = getAccountId()
  const threadId = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.remoteId ?? s.threads.mainThreadId)
  const [target, setTarget] = useState<OpenFile>()
  const selectedFile = !viewing && !hidden && target?.threadId === threadId ? target.file : undefined
  const [autoOpen] = useFeature("autoOpen")
  useAuiEvent("thread.runEnd", event => {
    if (!signedIn || !autoOpen || mobile || viewing || selectedFile) return
    const item = aui.threads.item("main").getState()
    if (item.id !== event.threadId) return
    const last = aui.thread.getState().messages.at(-1)
    if (last?.role !== "assistant" || last.status.type !== "complete") return
    const part = last.content.find(p => p.type === "data" && p.name === "task")
    if (part?.type !== "data") return
    const task = part.data as TaskState
    const file = task.artifacts?.[0]
    if (!file || task.phase !== "completed" || task.account !== account || task.messageId !== last.id ||
        task.threadId !== (item.remoteId ?? item.id) || opened.has(task.id)) return
    opened.add(task.id)
    openFile({ threadId: task.threadId, file, preview: true })
  })
  const hasMessages = useAuiState(s => !s.thread.isEmpty) && !hidden
  const [panel, setPanel] = useState<{ taskId?: string } | undefined>(() =>
    !mobile && localStorage.getItem(panelKey) === "open" ? {} : undefined)
  const showPanel = !viewing && signedIn && hasMessages && !!panel && !selectedFile
  const covered = mobile && (!!selectedFile || showPanel)
  useEffect(() => {
    if (mobile || !signedIn) return
    return aui.subscribe(() => {
      const item = aui.threads.item("main").getState()
      const id = item.remoteId ?? item.id
      if (!expanded.has(id) && aui.thread.getState().tasks.length) {
        expanded.add(id)
        setPanel({})
      }
    })
  }, [aui, mobile, signedIn])
  function openPanel(taskId?: string) {
    showPage(undefined)
    if (!mobile) localStorage.setItem(panelKey, "open")
    setTarget(undefined)
    setPanel({ taskId })
  }
  function closePanel() {
    if (!mobile) localStorage.setItem(panelKey, "closed")
    setPanel(undefined)
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-panel-toggle]")?.focus()
    })
  }
  const origin = useRef<HTMLElement | null>(null)
  const [drafts] = useState(() => new Map<string, { version: number; text: string }>())
  // 通知已选中目标会话。临时聊天还有未发内容或操作时，等用户自行退出再显示。
  useImperativeHandle(ref, () => () => {
    const draft = aui.composer.getState()
    if (busy || selectedFile || drafts.size || draft.text || draft.attachments.length) return
    if (!aui.thread.getState().messages.some(message => message.composer.isEditing)) onTemporary?.()
  }, [aui, busy, selectedFile, drafts, onTemporary])
  useEffect(() => {
    if (account && temporary) return () => {
      void import("@/features/artifacts/store").then(({ forgetTemporary }) => forgetTemporary({ account, threadId }))
      void import("@/features/workspace-folder/folder").then(({ forgetFolder }) => forgetFolder({ account, threadId }))
    }
  }, [account, temporary, threadId])
  function openFile(next: OpenFile) {
    showPage(undefined)
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setTarget(next)
  }
  function closeFile() {
    setTarget(undefined)
    requestAnimationFrame(() => {
      // 用户可能已经点进输入框。此时移走焦点会让回车重新打开文件，提问没有发出。
      if (document.activeElement !== document.body) return
      const button = origin.current
      if (button?.isConnected) button.focus({ preventScroll: true })
      else document.querySelector<HTMLElement>("[data-chat-input]")?.focus({ preventScroll: true })
    })
  }

  // 跨过 md 时整套抽屉直接卸载，原触发器已不可见。若设置等弹窗仍在，保留其焦点。
  function drawerFinalFocus() {
    if (document.activeElement?.closest('[data-slot="dialog-content"]')) return false
    return sidebarToggle.current?.offsetWidth ? sidebarToggle.current : true
  }

  // 所有登录入口都先打开登录弹窗，由用户选择 New API 登录或手动填写密钥。
  function login() {
    setLoginOpen(true)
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
    <UnlockContext.Provider value={id => {
      if (account && localStorage.getItem(pinKey(account))) setPrompt(id)
      else settings?.open({ category: "data", finalFocus: sidebarToggle })
    }}>
    <SidePanelContext.Provider value={openPanel}>
    <ArtifactContext.Provider value={openFile}>
    <PageContext.Provider value={pages && signedIn && !temporary ? {
      viewing,
      open(id) {
        drawer.current?.close()
        if (id === undefined) showPage("")
        else selectAnswer(id)
      },
      close: () => showPage(undefined),
    } : null}>
    <div className="chat-shell relative flex h-dvh w-full overflow-hidden">
      {!temporary && <>
        <aside
          aria-label={t("侧栏")}
          className={cn(
            "bg-muted/30 hidden h-full shrink-0 flex-col overflow-hidden border-r transition-[width] duration-200 md:flex motion-reduce:transition-none",
            sidebarCollapsed ? "w-12" : "w-65",
          )}
        >
          <div className="flex h-12 shrink-0 items-center overflow-hidden px-2">
            {!sidebarCollapsed && <span className="mr-auto ml-2 truncate text-lg font-semibold tracking-tight">{site.name}</span>}
            {!sidebarCollapsed && signedIn && <Bell />}
            {!sidebarCollapsed && hasThreads && <TooltipIconButton tooltip={t("搜索对话")} variant="ghost"
              className="size-8" onClick={() => document.querySelector<HTMLInputElement>("aside input[type=search]")?.focus()}>
              <SearchIcon className="size-4" />
            </TooltipIconButton>}
            <TooltipIconButton
              ref={sidebarToggle}
              variant="ghost"
              size="icon"
              tooltip={sidebarCollapsed ? t("显示侧栏") : t("隐藏侧栏")}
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
            aria-label={t("对话列表")}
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
                <ThreadListSearch value={search} onValueChange={setSearch} onSearchContent={() => showPalette("")} />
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
          <div inert={covered} className="absolute top-2 left-2 z-20 md:hidden">
            <SheetTrigger
              render={
                <Button variant="ghost" size="icon" className="bg-background/70 size-8">
                  <MenuIcon className="size-4" />
                  <span className="sr-only">{t("打开对话列表")}</span>
                </Button>
              }
            />
          </div>
          <SheetContent side="left" finalFocus={drawerFinalFocus} className="flex flex-col p-0 dark:bg-sidebar">
            <div className="flex h-12 shrink-0 items-center gap-2 pr-12 pl-4">
              <SheetTitle className="truncate text-sm font-medium">{site.name}</SheetTitle>
              {signedIn && <Bell onNavigate={() => drawer.current?.close()} />}
            </div>
            <div className="relative flex-1 overflow-y-auto p-3" onClick={closeMobileSidebarAfterNavigation}>
              <ThreadList onNavigate={() => drawer.current?.close()} onSearchContent={signedIn ? () => {
                drawer.current?.close()
                showPalette("")
              } : undefined} />
            </div>
            {signedIn && <AccountMenu />}
          </SheetContent>
        </Sheet>}
      </>}

      <main inert={covered} className="relative min-w-0 flex-1 overflow-hidden">
        <div hidden={viewing} className="absolute top-2 right-3 z-10 flex items-center gap-1">
        {signedIn && hasMessages && <Button variant="ghost" size="icon" data-panel-toggle
          aria-label={t("右侧栏")} title={t("右侧栏")} aria-expanded={showPanel} className="size-9 rounded-full"
          onClick={() => showPanel ? closePanel() : openPanel()}>
          <PanelRightIcon className="size-[18px]" />
        </Button>}
        {onTemporary && (
          <Button variant="ghost" aria-label={temporary ? t("退出临时聊天") : t("临时聊天")}
            title={busy ? t("请先结束当前操作") : temporary ? t("退出后清除临时消息") : t("临时聊天不写入本机历史")}
            disabled={busy} onClick={onTemporary} className={cn("h-9 rounded-full px-2", temporary && "max-md:bg-muted")}>
            <MessageSquareDashedIcon className="size-[18px]" />{temporary && <span className="max-md:hidden">{t("退出临时聊天")}</span>}
          </Button>
        )}
        </div>
        {!signedIn && (
          <Button className="absolute top-2 right-3 z-10 rounded-full px-4" onClick={login} aria-haspopup="dialog">
            {t("登录")}
          </Button>
        )}
        <LoginContext.Provider value={login}>{!hidden && children}</LoginContext.Provider>
        {pages && account && (viewing || answer !== undefined) && <Suspense fallback={null}>
          <Pages account={account} pageId={page} answerId={answer}
            open={id => { selectAnswer(undefined); showPage(id) }} close={() => { selectAnswer(undefined); showPage(undefined) }} />
        </Suspense>}
      </main>
      {showPanel && account && <Suspense fallback={null}>
        <SidePanel key={threadId} scope={{ account, threadId, temporary }} target={panel} close={closePanel} />
      </Suspense>}
      {selectedFile && account && <Suspense fallback={null}>
        <Workspace key={selectedFile.id + (target?.preview ? ":preview" : "")} scope={{ account, threadId, temporary }} file={selectedFile}
          drafts={drafts} preview={target?.preview} close={closeFile} />
      </Suspense>}
      {prompt && account && <Suspense><UnlockDialog account={account} close={() => setPrompt(undefined)} open={() => {
        setPrompt(undefined)
        showPage(undefined)
        begin(prompt)
        aui.threads.switchToThread(prompt, { unarchive: false })
        drawer.current?.close()
      }} /></Suspense>}
      {palette !== undefined && account && <Suspense>
        <CommandPalette initial={palette} account={account} close={() => showPalette(null)}
          temporary={busy ? undefined : onTemporary} openPanel={hasMessages ? openPanel : undefined}
          library={() => showLibrary(true)} />
      </Suspense>}
      {library && <Suspense><Library panel="资料库" onClose={() => showLibrary(false)} /></Suspense>}
      {loginOpen && <Suspense><LoginDialog draft={aui.composer.getState().text} onClose={() => setLoginOpen(false)} /></Suspense>}
    </div>
    </PageContext.Provider>
    </ArtifactContext.Provider>
    </SidePanelContext.Provider>
    </UnlockContext.Provider>
  )
}
