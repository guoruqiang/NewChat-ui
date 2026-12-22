"use client"

import { readBranch } from "@/features/export/use-export-markdown"
import { PageContext } from "@/features/pages/context"
import { ScheduleContext } from "@/features/schedule/runner"
import { historyErrors } from "@/lib/storage"
import { UnlockContext, lockNow, pinKey, setThreadLocks, useUnlocked } from "@/features/lock"
import { useSettings } from "@/components/layout/settings-context"
import { useT, localLabel } from "@/i18n"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { composerResets, useBeginThreadSwitch } from "./thread-switch"
import { getAccountId, getSession } from "@/lib/api/session"
import { useProjects, type Project } from "@/lib/projects"
import { useAttention } from "@/features/attention/store"
import { useFeature, useTools } from "@/lib/chat-options"
import {
  AuiIf,
  ThreadListItemMorePrimitive,
  ThreadListItemPrimitive,
  ThreadListPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react"
import {
  FileTextIcon, FolderIcon, FolderPlusIcon, FolderInputIcon, ImagesIcon, LibraryIcon, BlocksIcon,
  ArchiveIcon, ArchiveRestoreIcon, ChevronRightIcon, LockIcon, PinIcon, PinOffIcon, UnlockIcon, Loader2Icon,
  ClockIcon, DownloadIcon, MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "lucide-react"
import {
  forwardRef, lazy, Suspense, useContext,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type FC,
} from "react"

const ScheduleDialog = lazy(() => import("@/features/schedule/settings").then(m => ({ default: m.ScheduleDialog })))
const ProjectDialog = lazy(() => import("@/components/layout/project-dialog"))
const MoveThread = lazy(() => import("@/components/layout/project-dialog").then(m => ({ default: m.MoveThread })))
const Library = lazy(() => import("@/components/layout/library"))

export const ThreadList: FC<{ onNavigate?(): void; onSearchContent?(): void }> = ({ onNavigate, onSearchContent }) => {
  const t = useT()
  const [search, setSearch] = useState("")
  const hasThreads = useAuiState((s) => s.threads.threadIds.length + s.threads.archivedThreadIds.length > 0)

  return (
    <ThreadListRoot role="navigation" aria-label={t("对话列表")}>
      <ThreadListActions onNavigate={onNavigate} />
      {(hasThreads || onSearchContent) && <ThreadListSearch hidden={!hasThreads} value={search} onValueChange={setSearch} onSearchContent={onSearchContent} />}
      <ThreadListItems searchQuery={hasThreads ? search : ""} />
    </ThreadListRoot>
  )
}

export const ThreadListSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<typeof Input>, "value" | "onChange"> & {
    value: string
    onValueChange: (value: string) => void
    onSearchContent?(): void
  }
>(({ className, value, onValueChange, onSearchContent, ...props }, ref) => {
  const t = useT()
  return (
    <div data-slot="aui_thread-list-search" className="relative h-10 px-0.5 py-1">
      <button type="button" disabled={!onSearchContent} aria-label={t("搜索对话内容")} onClick={onSearchContent}
        className="text-muted-foreground absolute start-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md">
        <SearchIcon data-slot="aui_thread-list-search-icon" className="size-4" />
      </button>
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-label={t("搜索对话")}
        placeholder={t("搜索对话")}
        className={cn("h-8 ps-8 text-sm", className)}
        {...props}
      />
    </div>
  )
})

ThreadListSearch.displayName = "ThreadListSearch"

export const ThreadListRoot: FC<ComponentPropsWithoutRef<typeof ThreadListPrimitive.Root>> = ({
  className,
  ...props
}) => {
  return (
    <ThreadListPrimitive.Root
      data-slot="aui_thread-list-root"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  )
}

export const ThreadListItems: FC<ComponentPropsWithoutRef<"div"> & { searchQuery?: string }> = ({
  className,
  searchQuery = "",
  ...props
}) => {
  return (
    <div
      data-slot="aui_thread-list-items"
      className={cn("flex flex-col gap-0.5 empty:hidden", className)}
      {...props}
    >
      <AuiIf condition={(s) => s.threads.isLoading}>
        <ThreadListSkeleton />
      </AuiIf>
      <AuiIf condition={(s) => !s.threads.isLoading}>
        <ThreadListItemGroups searchQuery={searchQuery} />
      </AuiIf>
    </div>
  )
}

const dateGroupLabel = (date: Date | undefined, startOfToday: number, startOfYesterday: number): string => {
  if (!date || date.getTime() >= startOfToday) return "今天"
  if (date.getTime() >= startOfYesterday) return "昨天"
  return "更早"
}

const startOfLocalDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

const subscribeToNextDay = (onDayChange: () => void) => {
  let timeout: number
  const scheduleNextDay = () => {
    const now = new Date()
    const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
    timeout = window.setTimeout(() => {
      onDayChange()
      scheduleNextDay()
    }, startOfTomorrow - now.getTime())
  }
  scheduleNextDay()
  return () => window.clearTimeout(timeout)
}

const getStartOfToday = () => startOfLocalDay(new Date())

// A server render and hydration see no day start, so a prerender never reads
// the clock; a client-only mount groups on its first render.
const getServerStartOfToday = () => undefined

const useStartOfToday = () =>
  useSyncExternalStore<number | undefined>(subscribeToNextDay, getStartOfToday, getServerStartOfToday)

export type ThreadListGroup = { label: string; indices: number[] }

export const useThreadListGroups = (searchQuery = "") => {
  const { current } = useProjects()
  const threadIds = useAuiState(s => s.threads.threadIds)
  const archived = useAuiState(s => s.threads.archivedThreadIds)
  const threadItems = useAuiState(s => s.threads.threadItems)
  const query = searchQuery.trim().toLowerCase()
  const today = useStartOfToday()

  return useMemo(() => {
    const items = new Map(threadItems.map(item => [item.id, item]))
    const yesterday = new Date(today ?? 0)
    yesterday.setDate(yesterday.getDate() - 1)
    const groups: ThreadListGroup[] = []
    const locked: { index: number; archived: boolean }[] = []
    const saved: number[] = []
    const regular: { index: number; date?: Date; pinned: number }[] = []
    for (const ids of [threadIds, archived]) ids.forEach((id, index) => {
      const item = items.get(id)
      if (!item) return
      const { lastMessageAt, pinned, projectId, locked: hidden } = item.custom ?? {}
      if (hidden) {
        if (!query) locked.push({ index, archived: ids === archived })
        return
      }
      if (query ? !(item.title || localLabel("未命名对话")).toLowerCase().includes(query)
        : current && projectId !== current.id) return
      if (ids === archived) saved.push(index)
      else regular.push({
        index, date: item.lastMessageAt ?? (typeof lastMessageAt === "number" ? new Date(lastMessageAt) : undefined),
        pinned: typeof pinned === "number" ? pinned : 0,
      })
    })
    regular.sort((a, b) => b.pinned - a.pinned ||
      (b.date?.getTime() ?? Number.MAX_SAFE_INTEGER) - (a.date?.getTime() ?? Number.MAX_SAFE_INTEGER))
    const dated = today !== undefined && regular.some(item => item.date)
    for (const { index, date, pinned } of regular) {
      const label = pinned ? "已置顶" : dated ? dateGroupLabel(date, today, yesterday.getTime()) : ""
      const last = groups.at(-1)
      if (last?.label === label) last.indices.push(index)
      else groups.push({ label, indices: [index] })
    }
    return { threadIds, archived, groups, locked, saved }
  }, [threadIds, archived, threadItems, query, today, current])
}

const ThreadListItemGroups: FC<{ searchQuery?: string }> = ({ searchQuery = "" }) => {
  const t = useT()
  const { threadIds, archived, groups, locked, saved } = useThreadListGroups(searchQuery)
  const unlocked = useUnlocked()
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState("")
  const query = searchQuery.trim()
  const open = query ? collapsed !== query : expanded
  if (searchQuery.trim() && !groups.length && !saved.length) {
    return <div data-slot="aui_thread-list-empty" className="text-muted-foreground px-2.5 py-4 text-sm">
      {t("没有找到相关对话")}
    </div>
  }
  const row = (index: number, saved = false) => (
    <ThreadListPrimitive.ItemByIndex key={(saved ? archived : threadIds)[index]} index={index}
      archived={saved} components={{ ThreadListItem }} />
  )
  const labelClass = "text-muted-foreground px-2.5 pt-3 pb-1 text-xs font-medium"
  return <>
    {groups.map(group => <Fragment key={group.label}>
      {group.label && <div data-slot="aui_thread-list-group-label" className={labelClass}>{localLabel(group.label)}</div>}
      {group.indices.map(index => row(index))}
    </Fragment>)}
    {!!saved.length && <>
      <button className={cn(labelClass, "flex items-center gap-1")} aria-expanded={open}
        onClick={() => query ? setCollapsed(open ? query : "") : setExpanded(!open)}>
        <ChevronRightIcon className={cn("size-3", open && "rotate-90")} />
        {t("已归档 ({n})", { n: saved.length })}
      </button>
      {open && saved.map(index => row(index, true))}
    </>}
    {!!locked.length && <>
      <div className={cn(labelClass, "flex items-center justify-between")}>
        {t("已锁定")}
        {unlocked && <button onClick={lockNow}>{t("立即锁定")}</button>}
      </div>
      {locked.map(item => row(item.index, item.archived))}
    </>}
  </>
}

export const ThreadListNew = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { labelClassName?: string }
>(({ className, labelClassName, children, ...props }, ref) => {
  const t = useT()
  const aui = useAui()
  const isNew = useAuiState((s) => s.threads.newThreadId === s.threads.mainThreadId)
  const beginSwitch = useBeginThreadSwitch()
  return (
    <ThreadListPrimitive.New
      onClick={() => {
        beginSwitch(aui.threads.getState().newThreadId, getAccountId() ? null : undefined)
        if (isNew) {
          composerResets.dispatchEvent(new Event("reset"))
          void aui.composer.reset()
        }
      }}
      render={
        <Button
          ref={ref}
          variant="ghost"
          data-slot="aui_thread-list-new"
          className={cn(
            "hover:bg-muted data-active:bg-muted h-8 justify-start gap-2 rounded-md px-2.5 text-sm font-normal",
            className,
          )}
          {...props}
        />
      }
    >
      {children ?? (
        <>
          <PlusIcon data-slot="aui_thread-list-new-icon" className="size-4 shrink-0" />
          <span data-slot="aui_thread-list-new-label" className={cn("whitespace-nowrap", labelClassName)}>
            {t("新对话")}
          </span>
        </>
      )}
    </ThreadListPrimitive.New>
  )
})

ThreadListNew.displayName = "ThreadListNew"

export function ThreadListActions({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?(): void }) {
  const t = useT()
  const aui = useAui()
  const beginSwitch = useBeginThreadSwitch()
  const { projects, current, error } = useProjects()
  const [editing, edit] = useState<Project | "new">()
  const pages = useContext(PageContext)
  const [panel, setPanel] = useState<"资料库" | "工具">()
  const { choose, enabled } = useTools()
  const signedIn = !!getAccountId()
  function openProject(id: string) {
    const { newThreadId, mainThreadId } = aui.threads.getState()
    beginSwitch(newThreadId, id)
    if (newThreadId !== mainThreadId) aui.threads.switchToNewThread()
    onNavigate?.()
  }
  const row = cn(
    "overflow-hidden transition-all duration-200 motion-reduce:transition-none",
    collapsed ? "w-8 gap-0 px-2" : "w-full gap-2 px-2.5",
  )
  const label = cn(
    "overflow-hidden whitespace-nowrap transition-all duration-200 motion-reduce:transition-none",
    collapsed ? "max-w-0 opacity-0" : "max-w-24 opacity-100",
  )
  return (
    <>
      <ThreadListNew title={collapsed ? t("新对话") : undefined} className={row} labelClassName={label} />
      <Button
        variant="ghost"
        type="button"
        disabled={!signedIn || !enabled.image_generation}
        onClick={() => { pages?.close(); choose("image_generation") }}
        data-close-drawer
        aria-label={t("图像")}
        title={enabled.image_generation ? t("创建图像") : t("当前模型未启用图像生成")}
        className={cn(
          "h-8 justify-start rounded-md text-sm font-normal disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent",
          row,
        )}
      >
        <ImagesIcon className="size-4 shrink-0" />
        <span className={label}>{t("图像")}</span>
      </Button>
      {signedIn && <>
        {(["资料库", "页面", "工具"] as const).map(name => name === "页面" && !pages ? null : (
          <Button key={name} variant="ghost" title={t(name)} aria-label={t(name)}
            onClick={() => name === "页面" ? pages!.open() : setPanel(name)}
            className={cn("h-8 justify-start rounded-md font-normal", row)}>
            {name === "页面" ? <FileTextIcon /> : name === "工具" ? <BlocksIcon /> : <LibraryIcon />}
            <span className={label}>{t(name)}</span>
          </Button>
        ))}
        {collapsed ? (
          <Button variant="ghost" className={cn("h-8", row)} title={t("新建项目")} aria-label={t("新建项目")}
            onClick={() => edit("new")}><FolderPlusIcon /></Button>
        ) : (
          <div className="mt-5 mb-3">
            <div className="text-muted-foreground flex h-8 items-center justify-between px-2.5 text-sm">
              {t("项目")}
              <button className="hover:text-foreground rounded-md p-1" aria-label={t("新建项目")}
                title={t("新建项目")} onClick={() => edit("new")}><PlusIcon className="size-4" /></button>
            </div>
            {!projects.length && <Button variant="ghost" onClick={() => edit("new")} className="h-9 w-full justify-start px-2.5 font-normal">
              <FolderPlusIcon />{t("创建第一个项目")}
            </Button>}
            {error && <p className="text-destructive px-2 text-xs">{t("无法读取本机项目。")}</p>}
            {projects.map(p => (
              <div key={p.id} className={cn("group hover:bg-muted flex items-center rounded-lg", current?.id === p.id && "bg-muted")}>
                <button className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2.5 text-sm" data-close-drawer
                  onClick={() => openProject(p.id)} title={p.name}>
                  {p.pinned ? <PinIcon className="size-4 shrink-0" /> : <FolderIcon className="size-4 shrink-0" />}<span className="truncate">{p.name}</span>
                </button>
                <button data-slot="project-more" className="text-muted-foreground hover:text-foreground rounded-md p-2 md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                  aria-label={t("设置项目 {name}", { name: p.name })} onClick={() => edit(p)}><MoreHorizontalIcon className="size-4" /></button>
              </div>
            ))}
            <div className="text-muted-foreground mt-6 truncate px-2.5 text-sm">
              {current ? t("{name} 的对话", { name: current.name }) : t("最近")}
            </div>
          </div>
        )}
        <Suspense>
          {editing && <ProjectDialog project={editing === "new" ? undefined : editing}
            onCreate={openProject} onClose={() => edit(undefined)} />}
          {panel && <Library panel={panel} onClose={() => setPanel(undefined)} onNavigate={onNavigate} />}
        </Suspense>
      </>}
    </>
  )
}

const ThreadListSkeleton: FC = () => {
  const t = useT()
  return (
    <div role="status" aria-label={t("正在加载对话")} className="flex flex-col gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-slot="aui_thread-list-skeleton-wrapper"
          className="flex h-8 items-center px-2.5"
        >
          <Skeleton
            data-slot="aui_thread-list-skeleton"
            className="h-3.5 w-full motion-reduce:animate-none"
          />
        </div>
      ))}
    </div>
  )
}

export const ThreadListItem: FC = () => {
  const t = useT()
  const beginSwitch = useBeginThreadSwitch()
  const aui = useAui()
  const id = useAuiState((s) => s.threadListItem.id)
  const archived = useAuiState(s => s.threadListItem.status === "archived")
  const locked = useAuiState(s => s.threadListItem.custom?.locked === true)
  const unlocked = useUnlocked()
  const open = useContext(UnlockContext)
  const Trigger = archived ? "button" : ThreadListItemPrimitive.Trigger
  const attention = useAttention(useAuiState(s => s.threadListItem.remoteId))
  const isRunning = useAuiState(s => s.threadListItem.isRunning) && (!attention || attention.state === "running")
  const [isRenaming, setIsRenaming] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)

  useEffect(() => {
    if (isRenaming || !restoreFocusRef.current) return
    restoreFocusRef.current = false
    triggerRef.current?.focus()
  }, [isRenaming])

  if (locked && !unlocked) return (
    <button className="hover:bg-muted flex h-8 items-center gap-2 rounded-md px-2.5 text-sm" onClick={() => open(id)}>
      <LockIcon className="size-3.5" />{t("已锁定的对话")}
    </button>
  )

  return (
    <ThreadListItemPrimitive.Root
      data-slot="aui_thread-list-item"
      className="group hover:bg-muted focus-visible:bg-muted data-active:bg-muted has-focus-visible:bg-muted has-data-[state=open]:bg-muted relative flex h-8 items-center rounded-md transition-colors focus-visible:outline-none"
    >
      {isRenaming ? (
        <ThreadListItemRename
          onDone={(restoreFocus) => {
            restoreFocusRef.current = restoreFocus
            setIsRenaming(false)
          }}
        />
      ) : (
        <Trigger
          ref={triggerRef}
          onClick={() => {
            beginSwitch(id)
            if (archived) aui.threads.switchToThread(id, { unarchive: false })
          }}
          data-slot="aui_thread-list-item-trigger"
          className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center rounded-md px-2.5 text-start text-sm outline-none group-hover:pe-9 group-has-focus-visible:pe-9 group-has-data-[state=open]:pe-9 group-data-active:pe-9 focus-visible:ring-1"
        >
          {isRunning && (
            <Loader2Icon
              aria-hidden
              data-slot="aui_thread-list-item-running"
              className="text-muted-foreground me-1.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            />
          )}
          {(attention?.state === "input" || attention?.state === "failed") && (
            <span role="img" aria-label={t(attention.state === "failed" ? "失败" : "待你回复")}
              className={cn("me-1.5 size-2 shrink-0 rounded-full", attention.state === "failed" ? "bg-red-500" : "bg-blue-500")} />
          )}
          {attention?.unread && <span className="sr-only">{t("未读")}</span>}
          <span data-slot="aui_thread-list-item-title" className={cn("min-w-0 flex-1 truncate", attention?.unread && "font-semibold")}>
            <ThreadListItemPrimitive.Title fallback={t("未命名对话")} />
          </span>
          {isRunning && <span className="sr-only">{t("正在回复")}</span>}
        </Trigger>
      )}
      <ThreadListItemMore onRename={() => setIsRenaming(true)} />
    </ThreadListItemPrimitive.Root>
  )
}

const ThreadListItemRename: FC<{
  onDone: (restoreFocus: boolean) => void
}> = ({ onDone }) => {
  const t = useT()
  const aui = useAui()
  const title = useAuiState((s) => s.threadListItem.title) ?? ""
  const [value, setValue] = useState(title)
  const settledRef = useRef(false)
  const selectedRef = useRef(false)

  // Handlers read the input from their event because React 18 drops a `ref` passed to the function component `Input`.
  const commit = (input: HTMLInputElement | null) => {
    if (settledRef.current) return
    settledRef.current = true

    const next = value.trim()
    if (!next || next === title) {
      onDone(input !== null)
      return
    }

    // Deferred so a synchronous throw lands on the rejection path too.
    Promise.resolve()
      .then(() => aui.threadListItem.rename(next))
      .then(
        () => {
          onDone(input?.matches(":focus") === true)
        },
        () => {
          settledRef.current = false
        },
      )
  }

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onDone(true)
  }

  return (
    <Input
      autoFocus
      data-slot="aui_thread-list-item-rename"
      aria-label={t("重命名对话")}
      value={value}
      className="h-7 min-w-0 flex-1 ps-2.5 pe-9 text-sm"
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => {
        if (selectedRef.current) return
        selectedRef.current = true
        event.currentTarget.select()
      }}
      onBlur={() => commit(null)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === "Enter") {
          event.preventDefault()
          commit(event.currentTarget)
        } else if (event.key === "Escape") {
          event.preventDefault()
          cancel()
        }
      }}
    />
  )
}

const ThreadListItemMore: FC<{ onRename: () => void }> = ({ onRename }) => {
  const t = useT()
  const aui = useAui()
  const { status, custom, isRunning, remoteId } = useAuiState(s => s.threadListItem)
  const [schedule] = useFeature("schedule")
  const [scheduling, setScheduling] = useState(false)
  const [exportError, fail] = useState(false)
  const settings = useSettings()
  const trigger = useRef<HTMLButtonElement>(null)
  const threads = useContext(ScheduleContext)!
  const Archive = status === "archived" ? ThreadListItemPrimitive.Unarchive : ThreadListItemPrimitive.Archive
  function toggle(key: "pinned" | "locked") {
    const item = aui.threadListItem
    const { id, custom } = item.getState()
    if (key === "pinned") {
      const next = { ...custom }
      if (next.pinned) delete next.pinned
      else next.pinned = Date.now()
      return item.updateCustom(next)
    }
    if (!custom?.locked) {
      if (!localStorage.getItem(pinKey(getAccountId()!))) {
        settings?.open({ category: "data", finalFocus: trigger })
        return
      }
      lockNow()
    }
    void setThreadLocks(threads, [id], !custom?.locked).catch(() => historyErrors.dispatchEvent(new Event("error")))
  }
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [moving, setMoving] = useState(false)
  const title = useAuiState((s) => s.threadListItem.title) || t("未命名对话")
  return (
    <>
      <ThreadListItemMorePrimitive.Root sharedFocusGroup>
        <ThreadListItemMorePrimitive.Trigger
          render={
            <Button
              variant="ghost"
              size="icon"
              ref={trigger}
              data-slot="aui_thread-list-item-more"
              className="data-[state=open]:bg-accent absolute end-1.5 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 group-data-active:opacity-100 data-[state=open]:opacity-100"
            />
          }
        >
          <MoreHorizontalIcon className="size-3.5" />
          <span className="sr-only">{t("更多操作")}</span>
        </ThreadListItemMorePrimitive.Trigger>
        <ThreadListItemMorePrimitive.Content
          side="right"
          align="start"
          sideOffset={6}
          data-slot="aui_thread-list-item-more-content"
          className="bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-32 overflow-hidden rounded-xl border p-1.5 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none"
        >
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
            onSelect={onRename}
          >
            <PencilIcon className="size-4" />
            {t("重命名")}
          </ThreadListItemMorePrimitive.Item>
          <ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none"
            onSelect={() => setMoving(true)}>
            <FolderInputIcon className="size-4" />{t("移至项目")}
          </ThreadListItemMorePrimitive.Item>
          <ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none"
            onSelect={() => toggle("pinned")}>
            {custom?.pinned ? <><PinOffIcon className="size-4" />{t("取消置顶")}</> : <><PinIcon className="size-4" />{t("置顶")}</>}
          </ThreadListItemMorePrimitive.Item>
          {remoteId && !custom?.locked && <ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none"
            onSelect={async () => {
              try {
                const key = getSession()?.apiKey
                const messages = await readBranch(aui, remoteId)
                const { downloadOffline } = await import("@/features/share/offline")
                await downloadOffline(title, messages, "markdown", key)
              } catch { fail(true) }
            }}>
            <DownloadIcon className="size-4" />{t("导出离线文件")}
          </ThreadListItemMorePrimitive.Item>}
          {schedule && remoteId && !custom?.locked && <ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none"
            onSelect={() => setScheduling(true)}>
            <ClockIcon className="size-4" />{t("定时检查")}
          </ThreadListItemMorePrimitive.Item>}
          <Archive render={<ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none" />}>
            {status === "archived" ? <><ArchiveRestoreIcon className="size-4" />{t("取消归档")}</> :
              <><ArchiveIcon className="size-4" />{t("归档")}</>}
          </Archive>
          <ThreadListItemMorePrimitive.Item
            className="hover:bg-accent focus:bg-accent flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none data-disabled:opacity-50"
            disabled={isRunning && !custom?.locked} onSelect={() => toggle("locked")}>
            {custom?.locked ? <><UnlockIcon className="size-4" />{t("解除锁定")}</> : <><LockIcon className="size-4" />{t("锁定对话")}</>}
          </ThreadListItemMorePrimitive.Item>
          <ThreadListItemMorePrimitive.Item
            className="text-destructive focus:bg-destructive/10 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none"
            onSelect={() => setConfirmDelete(true)}
          >
            <TrashIcon className="size-4" /> {t("删除")}
          </ThreadListItemMorePrimitive.Item>
        </ThreadListItemMorePrimitive.Content>
      </ThreadListItemMorePrimitive.Root>
      {exportError && <AlertDialog open onOpenChange={fail}>
        <AlertDialogContent>
          <AlertDialogTitle>{t("下载失败，请重试。")}</AlertDialogTitle>
          <AlertDialogCancel>{t("关闭")}</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>}
      {scheduling && remoteId && !custom?.locked && <Suspense><ScheduleDialog threadId={remoteId} onClose={() => setScheduling(false)} /></Suspense>}
      {moving && <Suspense><MoveThread onClose={() => setMoving(false)} /></Suspense>}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除对话？")}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">
              {t("将从本机删除「{title}」及其中的全部消息。删除后无法恢复。", { title })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <ThreadListItemPrimitive.Delete render={<AlertDialogAction variant="destructive" />}>
              {t("确认删除")}
            </ThreadListItemPrimitive.Delete>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
