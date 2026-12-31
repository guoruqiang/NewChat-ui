import { stopCollecting, useAccepted, useCollecting, useReplyCollecting } from "@/lib/image-progress"
import { useFolder } from "@/features/workspace-folder/entry"
import { PageContext } from "@/features/pages/context"
import { useT } from "@/i18n"
import { isPartialRevision } from "@/features/artifacts/grant"
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiEvent,
  useAuiState,
  unstable_useComposerInputHistory,
} from "@assistant-ui/react"
import { useActionBarCopy } from "@assistant-ui/core/react"
import { useMediaQuery } from "@base-ui/react/unstable-use-media-query"
import {
  ArrowUpIcon,
  AudioLines,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  Download,
  Mic,
  MessageCircleQuestionMarkIcon,
  MoreHorizontal,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  Volume2,
} from "lucide-react"
import { Suspense, useContext, useRef, useState, useSyncExternalStore, type FC, type ReactNode } from "react"
import { lazyPart } from "@/lib/lazy"
import { ContextConfirm } from "@/components/layout/context-confirm"
import { useCompact, useContextCheck } from "@/components/layout/use-context-check"
import { ChatError, LoginExpired } from "@/components/layout/chat-error"
import { useLogin } from "@/components/layout/login-context"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { site } from "@/config/site"
import { useExportMarkdown } from "@/features/export/use-export-markdown"
import { cn } from "@/lib/utils"
import { ComposerAttachments, UserMessageAttachments } from "./attachment.aui"
import { ComposerMenu } from "./composer-menu"
import { ComposerMode } from "./chat-tools"
import { ModelPicker } from "@/features/models/model-picker"
import { useProjects } from "@/lib/projects"
import { siteFeature, useEffort, useFeature, useSendWhileRunning } from "@/lib/chat-options"
import { askedFor, askFollowUps, subscribeAsked } from "@/lib/follow-ups"
import { suggestFollowUps, textRun } from "@/runtime/model-adapter"
import { parseSchedules, useSchedules } from "@/features/schedule/runner"
import { viaBackend } from "@/lib/api/http"
import { getSession } from "@/lib/api/session"
import { activeTask } from "@/runtime/tasks/active"
import { ComposerQuote, DirectiveText, MessageQuote, SelectionToolbar } from "./quote"
import { ContextUsage } from "./context-usage"
import { useAttachmentBlocked } from "./attachment-state"
import { visibleText } from "./citations"
import { AssistantParts, ImagePreviews } from "./message-parts"
import { TooltipIconButton } from "./tooltip-icon-button"
import { useSwitchInput } from "./thread-switch"
import { useRunningTask, stopCurrentTask } from "./task-controls"

const MemoryNotice = lazyPart(() => import("@/features/memory/notice"))
const FollowUps = lazyPart(() => import("./follow-ups"))
const FolderSelection = lazyPart(() => import("@/features/workspace-folder/selection"))
const ComposerTriggers = lazyPart(() => import("./composer-trigger"))
const MessageQueue = lazyPart(() => import("./message-queue"))

type ThreadProps = { signedIn: boolean; expired?: boolean; temporary?: boolean }

export function Thread(props: ThreadProps) {
  return <ContextConfirm><ThreadContent {...props} /></ContextConfirm>
}

function MissedChecks() {
  const t = useT()
  const id = useAuiState(s => s.threads.threadItems.find(item => item.id === s.threads.mainThreadId)?.remoteId)
  const raw = useSchedules(getSession()?.accountId)
  const missed = parseSchedules(raw).reduce((n, item) => n + (item.threadId === id ? item.missed : 0), 0)
  return missed ? <p className="text-muted-foreground mx-auto text-sm">{t("页面关闭期间错过 {n} 次", { n: missed })}</p> : null
}

function ThreadContent({ signedIn, expired, temporary }: ThreadProps) {
  const t = useT()
  const [memory] = useFeature("memory")
  const [schedule] = useFeature("schedule")
  const pages = useContext(PageContext)
  const locked = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.locked)
  const empty = useAuiState((s) => !s.thread.messages.length && (!s.thread.isLoading || s.threads.isLoading))
  const mobile = useMediaQuery("(max-width: 767px), (hover: none), (any-pointer: coarse)", {})
  const narrow = useMediaQuery("(width < 48rem)", {})
  const workspace = useFolder()
  const usage = signedIn && <ContextUsage instructions={workspace.folder?.instructions} />
  return (
    <ThreadPrimitive.Root hidden={pages?.viewing} className="flex h-full flex-col items-stretch bg-white px-4 text-[#0d0d0d] dark:bg-black dark:text-[#ececec]">
      {/* 窄屏的输入框只留加号和发送。两侧留出菜单按钮与右上角两个按钮的宽度。 */}
      {narrow && <div className="absolute inset-x-23 top-2 z-10 flex h-9 items-center justify-center max-[374px]:left-12">
        <ModelPicker signedIn={signedIn} header />
        {usage}
      </div>}
      {/* 欢迎页和历史页共用同一个输入框，切换时保留焦点、输入法和待提交的文字。 */}
      <ThreadPrimitive.Viewport
        className={empty
          ? "chat-empty flex grow flex-col items-center justify-center px-4"
          : "chat-viewport flex grow flex-col gap-8 overflow-y-scroll pt-16 max-md:mt-12 max-md:pt-4"}
      >
        {!empty && (
          <>
            <AuiIf condition={(s) => s.thread.isLoading && !s.threads.isLoading}>
              <p role="status" className="text-muted-foreground my-auto py-4 text-center text-sm">
                {t("正在加载对话…")}
              </p>
            </AuiIf>
            {signedIn && !temporary && !locked && schedule && <MissedChecks />}
            <ThreadPrimitive.Messages>
              {({ message }) => {
                if (message.composer.isEditing) return <EditComposer />
                if (message.role === "user") return <UserMessage mobile={mobile} />
                return <AssistantMessage memory={memory && !temporary && !locked} />
              }}
            </ThreadPrimitive.Messages>
          </>
        )}
        <ThreadPrimitive.ViewportFooter
          className={empty
            ? "mx-auto flex w-full max-w-3xl flex-col items-stretch gap-6"
            : "sticky bottom-0 mx-auto mt-auto flex w-full max-w-3xl flex-col gap-2 overflow-visible rounded-t-3xl bg-white pb-2 dark:bg-black"}
        >
          {empty ? <EmptyState signedIn={signedIn} expired={expired} temporary={temporary} /> : <ThreadScrollToBottom />}
          <ComposerPrimitive.TriggerPopoverRoot>
            <Composer signedIn={signedIn} workspace={workspace}>
              {!narrow && <>{usage}<ModelPicker signedIn={signedIn} /></>}
            </Composer>
          </ComposerPrimitive.TriggerPopoverRoot>
          {!empty && (
            <p className="text-center text-xs text-[#5d5d5d] dark:text-[#afafaf]">
              {temporary ? t("临时消息不会写入本机历史。退出或刷新会清除这些消息。") : t("{site} 也可能会犯错。请核查重要信息。", { site: site.name })}
            </p>
          )}
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
      {signedIn && !empty && <SelectionToolbar />}
    </ThreadPrimitive.Root>
  )
}

function EmptyState({ signedIn, expired, temporary }: ThreadProps) {
  const t = useT()
  const { current } = useProjects()
  const session = getSession()
  return (
    <>
      <h1 className="text-center text-2xl leading-7 font-normal text-[#0d0d0d] dark:text-[#ececec]">
        {temporary ? t("临时聊天") : current?.name ?? t("我们从哪里开始？")}
      </h1>
      {temporary && <p className="text-muted-foreground text-center text-sm">
        {t("消息和附件仅在本页保留，退出或刷新后清除。提问仍会发送给所选服务。")}
        {session && viaBackend(session) && t("生成的图片会在后端加密暂存，收到后删除，最长 1 小时。")}
      </p>}
      {!signedIn && <LoginExpired expired={expired} />}
    </>
  )
}

function Composer({ signedIn, workspace, children }: { signedIn: boolean; workspace: ReturnType<typeof useFolder>; children: ReactNode }) {
  const t = useT()
  const aui = useAui()
  const check = useContextCheck("send")
  const enqueue = useContextCheck("queue")
  const compact = useCompact()
  const [primary] = useSendWhileRunning()
  const history = unstable_useComposerInputHistory()
  const alternate = useRef(false)
  const [composing, setComposing] = useState(false)
  const [adding, setAdding] = useState(false)
  const thread = useAuiState(s => s.threads.mainThreadId)
  const mention = useAuiState(s => /(?:^|\s)@/.test(s.composer.text))
  const command = useAuiState(s => /(?:^|\s)\//.test(s.composer.text))
  const task = useRunningTask()
  const queued = useAuiState(s => s.composer.queue.length > 0)
  const running = useAuiState(s => s.thread.isRunning)
  const canQueue = useAuiState(s => s.thread.capabilities.queue)
  const login = useLogin()
  const input = useRef<HTMLTextAreaElement>(null)
  const { inputProps, deferSubmit } = useSwitchInput(input)
  useAuiEvent("composer.attachmentAdd", () => input.current?.focus({ preventScroll: true }))
  const attachmentBlocked = useAttachmentBlocked()
  const modelReady = useAuiState((s) => !!s.modelContext.modelName) && !attachmentBlocked && !adding && !workspace.busy
  // 回车走表单，发送按钮直接调用 composer。原样重发失败的提问时，复用原消息与附件。
  function beforeSend(event: React.SyntheticEvent) {
    if (deferSubmit(event)) return
    // 命令菜单按需加载。没等它出现就回车时，也不能把命令当成提问发出去。
    if (signedIn && aui.composer.getState().text.trim() === "/compact") {
      event.preventDefault()
      if (!modelReady || !compact.ready()) return
      aui.composer.setText("")
      return compact.start()
    }
    if (task) {
      event.preventDefault()
      if (task.ended) return
      const submitter = (event.nativeEvent as SubmitEvent).submitter
      const queue = submitter ? submitter.getAttribute("name") === "queue" : (primary === "queue") !== alternate.current
      if (queue || task.finalRound || aui.composer.getState().runConfig.custom?.preset === "research") {
        if (modelReady) enqueue(event)
        return
      }
      const { text, quote, attachments } = aui.composer.getState()
      if (!text.trim() || attachments.length || adding) return
      if (activeTask(task.id, getSession())?.interaction.supplement(text, quote)) {
        aui.composer.setText("")
        aui.composer.setQuote(undefined)
        input.current?.focus()
      }
      return
    }
    if (!signedIn || !modelReady) {
      event.preventDefault()
      if (!signedIn && aui.composer.getState().text.trim()) login()
      return
    }
    check(event, { folder: workspace.folder, signal: workspace.signal })
  }
  return (
    <ComposerPrimitive.AttachmentDropzone asChild>
      <ComposerPrimitive.Root
        onSubmit={beforeSend}
        className="chat-composer group/composer relative flex w-full flex-col rounded-[28px] border border-[#e5e5e5] bg-white px-2 py-2 focus-within:border-[#d0d0d0] data-[dragging=true]:border-dashed data-[dragging=true]:border-foreground/60 dark:border-transparent dark:bg-[#212121] dark:focus-within:border-transparent"
      >
        {signedIn && (adding || !composing && (mention || command)) && <Suspense>
          <ComposerTriggers key={thread} review={workspace.review} composing={composing} mention={mention} loading={adding} onLoading={setAdding} />
        </Suspense>}
        {(task || queued) && <Suspense><MessageQueue task={task} disabled={!modelReady} primary={primary} /></Suspense>}
        <ComposerQuote />
        <ComposerAttachments />
        {workspace.enabled && (workspace.busy || workspace.error || workspace.folder || workspace.reviewing) &&
          <Suspense><FolderSelection {...workspace} /></Suspense>}
        {signedIn && <ComposerMode />}
        <div className="flex items-end gap-1 max-[420px]:gap-0">
          <ComposerMenu signedIn={signedIn} workspace={workspace} />
          <ComposerPrimitive.Input
            {...inputProps}
            ref={input}
            autoFocus
            data-chat-input
            submitMode={running && !task ? "none" : "enter"}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={event => {
              setComposing(false)
              inputProps.onCompositionEnd(event)
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (composing) setComposing(false)
              history.onKeyDown(event)
              // 原语在两种回车下都提交同一表单，只记录修饰键。屏蔽上游中断当前任务的 steer 快捷键。
              alternate.current = event.ctrlKey || event.metaKey
              if (canQueue && event.key === "Enter" && alternate.current && event.shiftKey)
                event.preventDefault()
            }}
            placeholder={t("输入问题")}
            aria-label={t("输入问题")}
            rows={1}
            addAttachmentOnPaste
            enterKeyHint="send"
            className="max-h-52 min-h-9 min-w-28 flex-1 resize-none bg-transparent py-1.5 pr-2 pl-1 text-base text-[#0d0d0d] outline-none placeholder:text-[#8e8e8e] dark:text-[#ececec]"
          />
          <div className="flex min-w-0 shrink items-center gap-1 max-[420px]:gap-0">
            {children}
            <ComposerPrimaryAction signedIn={signedIn} modelReady={modelReady} beforeSend={beforeSend} />
          </div>
        </div>
      </ComposerPrimitive.Root>
    </ComposerPrimitive.AttachmentDropzone>
  )
}

const primaryAction =
  "flex size-9 shrink-0 items-center justify-center rounded-full bg-[#0d0d0d] text-white transition-opacity disabled:opacity-30 dark:bg-white dark:text-black"

function VoiceModeButton() {
  const t = useT()
  // 后端支持实时语音后，在 useLocalRuntime 的 adapters.voice 接入，并在这里连接会话。
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} className="rounded-full" />}>
          <button
            type="button"
            aria-label={t("语音模式")}
            aria-description={t("暂未开放")}
            disabled
            className="pointer-events-none flex size-9 items-center justify-center rounded-full bg-[#0d0d0d] text-white opacity-30 hover:bg-[#0d0d0d] dark:bg-white dark:text-black dark:hover:bg-white"
          >
            <AudioLines className="size-5" />
          </button>
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="top">{t("暂未开放")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function ComposerPrimaryAction({ signedIn, modelReady, beforeSend }: {
  signedIn: boolean
  modelReady: boolean
  beforeSend(event: React.SyntheticEvent): void
}) {
  const t = useT()
  const aui = useAui()
  const task = useRunningTask()
  const running = useAuiState((s) => s.thread.isRunning || !!s.composer.submission)
  const empty = useAuiState((s) => !s.composer.text.trim() && s.composer.attachments.length === 0)
  const dictating = useAuiState((s) => s.composer.dictation != null)
  if (running && task) return <button className={primaryAction} type="button" disabled={!!task.ended} aria-label={t("停止生成")}
    onClick={() => stopCurrentTask(aui, task.id)}><div className="size-2.5 rounded-[2px] bg-current" /></button>
  if (running) {
    return (
      <ComposerPrimitive.Cancel className={primaryAction} aria-label={t("停止生成")}
        onClick={() => stopCollecting(aui.thread.getState().messages.at(-1)?.id)}>
        <div className="size-2.5 rounded-[2px] bg-current" />
      </ComposerPrimitive.Cancel>
    )
  }
  if (dictating) {
    return (
      <ComposerPrimitive.StopDictation className={primaryAction} aria-label={t("停止语音输入")}>
        <div className="size-2.5 animate-pulse rounded-[2px] bg-current" />
      </ComposerPrimitive.StopDictation>
    )
  }
  return (
    <>
      {empty && (
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <ComposerPrimitive.Dictate asChild>
            <TooltipIconButton
              tooltip={t("语音输入")}
              side="top"
              aria-label={t("语音输入")}
              className="flex size-9 items-center justify-center rounded-full text-[#5d5d5d] transition-colors hover:bg-black/[0.07] hover:text-[#5d5d5d] dark:text-[#cdcdcd] dark:hover:bg-white/15 dark:hover:text-[#cdcdcd]"
            >
              <Mic className="size-5" />
            </TooltipIconButton>
          </ComposerPrimitive.Dictate>
        </AuiIf>
      )}
      {empty && site.features.voiceMode ? (
        <VoiceModeButton />
      ) : signedIn ? (
        <ComposerPrimitive.Send
          aria-label={t("发送")}
          className={primaryAction}
          disabled={empty || !modelReady}
          onClick={beforeSend}
        >
          <ArrowUpIcon className="size-6" />
        </ComposerPrimitive.Send>
      ) : (
        <button type="submit" className={primaryAction} disabled={empty} aria-label={t("发送")} title={t("登录后发送")}>
          <ArrowUpIcon className="size-6" />
        </button>
      )}
    </>
  )
}

const ThreadScrollToBottom: FC = () => {
  const t = useT()
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip={t("滚到底部")}
        className="bg-background absolute -top-10 z-10 self-center rounded-full border p-2 disabled:invisible dark:border-white/15 dark:bg-[#2a2a2a]"
      >
        <ChevronDownIcon className="size-5" />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  )
}

const assistantActionClassName =
  "flex size-8 items-center justify-center rounded-lg text-[#5d5d5d] transition-colors hover:bg-black/[0.07] hover:text-[#5d5d5d] dark:text-[#cdcdcd] dark:hover:bg-white/15 dark:hover:text-[#cdcdcd]"

function CopyButton() {
  const t = useT()
  const assistant = useAuiState(s => s.message.role === "assistant")
  const { copy, disabled, isCopied } = useActionBarCopy({
    copyToClipboard: text => navigator.clipboard.writeText(assistant ? visibleText(text) : text),
  })
  return (
    <TooltipIconButton tooltip={isCopied ? t("已复制") : t("复制")} side="top" className={assistantActionClassName}
      onClick={copy} disabled={disabled}>
      {isCopied ? <CheckIcon className="size-5" /> : <CopyIcon className="size-5" />}
    </TooltipIconButton>
  )
}

function UserMessage({ mobile }: { mobile: boolean }) {
  const collecting = useCollecting(useAuiState(s => s.message.id))
  const t = useT()
  const [focused, setFocused] = useState(false)
  return (
    <MessagePrimitive.Root
      data-role="user"
      tabIndex={mobile ? undefined : 0}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      className="relative mx-auto flex w-full max-w-3xl flex-col items-end gap-1"
    >
      <UserMessageAttachments />
      <div className="max-w-[70%] rounded-[22px] bg-[#0d0d0d] px-4 py-2.5 leading-6 wrap-anywhere text-white empty:hidden dark:bg-[#ececec] dark:text-[#0d0d0d]">
        <MessageQuote />
        <MessagePrimitive.Parts components={{ Text: DirectiveText }} />
      </div>
      <div className="flex items-center gap-0.5">
        <ActionBarPrimitive.Root
          hideWhenRunning={!mobile}
          autohide={mobile || focused ? "never" : "always"}
          autohideFloat="single-branch"
          className={cn("flex items-center", !mobile && "only:absolute only:top-full only:right-0")}
        >
          <CopyButton />
          <AuiIf condition={s => !isPartialRevision(s.thread.messages, s.message.index)}>
            <ActionBarPrimitive.Edit asChild>
              <TooltipIconButton tooltip={t("编辑")} side="top" className={assistantActionClassName}>
                <PencilIcon className="size-5" />
              </TooltipIconButton>
            </ActionBarPrimitive.Edit>
          </AuiIf>
        </ActionBarPrimitive.Root>
        <BranchPicker className="h-8" />
      </div>
      {collecting && <ImagePreviews />}
      {collecting && <p role="status" className="text-muted-foreground self-start text-sm">{t("正在取回图片")}</p>}
    </MessagePrimitive.Root>
  )
}

const EditComposer: FC = () => {
  const t = useT()
  const blocked = useAttachmentBlocked()
  const check = useContextCheck("edit")
  function beforeEdit(event: React.SyntheticEvent) {
    if (blocked) event.preventDefault()
    else check(event)
  }
  return (
    <ComposerPrimitive.Root
      onSubmit={beforeEdit}
      className="mx-auto flex w-full max-w-3xl flex-col justify-end gap-1 rounded-3xl bg-[#e9e9e9]/50 dark:bg-[#323232]"
    >
      <ComposerQuote />
      <ComposerAttachments className="mx-3 mt-3" />
      <ComposerPrimitive.Input
        autoFocus
        aria-label={t("编辑问题")}
        className="text-foreground flex h-8 max-h-[min(40dvh,13rem)] w-full resize-none bg-transparent p-5 pb-0 outline-none dark:text-white"
      />

      <div className="m-3 mt-2 flex items-center justify-center gap-2 self-end">
        <ComposerPrimitive.Cancel className="bg-background text-foreground hover:bg-muted rounded-full px-3 py-2 text-sm font-semibold dark:bg-zinc-900 dark:text-white dark:hover:bg-zinc-800">
          {t("取消")}
        </ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send
          onClick={beforeEdit}
          disabled={blocked}
          className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-full px-3 py-2 text-sm font-semibold dark:bg-white dark:text-black dark:hover:bg-white/90"
        >
          {t("重新发送")}
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  )
}

// 只在需要用户知道时显示一行说明，正文出现后自动消失。
function ReplyStatus() {
  const t = useT()
  const id = useAuiState(s => s.message.id)
  const collecting = useReplyCollecting(id)
  const accepted = useAccepted(id)
  const answered = useAuiState(s => s.message.parts.some(p => p.type === "text" && !!p.text.trim()))
  const task = useAuiState(s => s.message.parts.some(p => p.type === "data" && p.name === "task"))
  const running = useAuiState(s => s.message.status?.type === "running")
  if (!running || !collecting && (!accepted || answered)) return null
  return <p role="status" className="text-muted-foreground mt-1 text-sm">
    {t(collecting ? "正在取回原回答。" : task ? "本轮已在后台生成。关闭网页后，回来会接着做。" : "已在后台生成，可以关闭网页。")}
  </p>
}

const AssistantMessage: FC<{ memory: boolean }> = ({ memory }) => {
  // 压缩记录只有一行说明，没有可复制或重新生成的内容。
  const compact = useAuiState(s => s.message.metadata.custom.mode === "compact")
  return <MessagePrimitive.Root data-role="assistant" className="relative mx-auto flex w-full max-w-3xl flex-col">
    <div className="min-w-0 wrap-anywhere text-[#0d0d0d] dark:text-[#ececec]">
      <AssistantParts />
      <ReplyStatus />
      <ChatError />
    </div>
    {!compact && <div className="-ml-2 flex items-center pt-1">
      <ActionBarPrimitive.Root hideWhenRunning className="flex items-center">
        <CopyButton />
        <AuiIf condition={(s) => s.thread.capabilities.speech}>
          <ReadAloud />
        </AuiIf>
        <Regenerate />
        <AssistantMore />
      </ActionBarPrimitive.Root>
      <BranchPicker className="ml-1" />
    </div>}
    {memory && !compact && <Suspense><MemoryNotice /></Suspense>}
    <Suggested />
  </MessagePrimitive.Root>
}

function Suggested() {
  const metadata = useAuiState(s => s.message.metadata)
  const asked = useSyncExternalStore(subscribeAsked, () => askedFor(metadata))
  const show = useAuiState(s => s.message.isLast && !s.thread.isRunning &&
    (!!asked || s.thread.suggestions[0]?.custom?.messageId === s.message.id))
  return show && <Suspense><FollowUps /></Suspense>
}

function Regenerate() {
  const t = useT()
  const check = useContextCheck("reload")
  const interrupted = useAuiState(s => isPartialRevision(s.thread.messages, s.message.index) || s.message.parts.some(p => p.type === "data" && p.name === "task" &&
    ["cancelled", "interrupted"].includes((p.data as { phase: string }).phase)))
  if (interrupted) return null
  return (
    <ActionBarPrimitive.Reload asChild onClick={check}>
      <TooltipIconButton tooltip={t("重新生成")} side="top" className={assistantActionClassName}>
        <RefreshCwIcon className="size-5" />
      </TooltipIconButton>
    </ActionBarPrimitive.Reload>
  )
}

function ReadAloud() {
  const t = useT()
  const speaking = useAuiState(s => s.message.speech != null)
  return speaking ? (
    <ActionBarPrimitive.StopSpeaking asChild>
      <TooltipIconButton tooltip={t("停止朗读")} side="top" className={assistantActionClassName}>
        <SquareIcon className="size-4 fill-current" />
      </TooltipIconButton>
    </ActionBarPrimitive.StopSpeaking>
  ) : (
    <ActionBarPrimitive.Speak asChild>
      <TooltipIconButton tooltip={t("朗读")} side="top" className={assistantActionClassName}>
        <Volume2 className="size-5" />
      </TooltipIconButton>
    </ActionBarPrimitive.Speak>
  )
}

function AssistantMore() {
  const t = useT()
  const { canExport, exportMarkdown } = useExportMarkdown()
  const pages = useContext(PageContext)
  const messageId = useAuiState(s => s.message.id)
  const locked = useAuiState(s => s.threads.threadItems.find(item => item.id === s.threads.mainThreadId)?.custom?.locked)
  const aui = useAui()
  const { temporary } = useEffort()
  // 自动追问默认关闭。没有开启时，可以只为这一条回答要一次。
  const [automatic] = useFeature("suggestions")
  const canSuggest = useAuiState(s => s.message.isLast && s.message.status?.type === "complete" && !s.thread.isRunning)
  function suggest() {
    const run = textRun(aui.modelContext.getState().modelName)
    const { messages } = aui.thread.getState()
    const threadId = temporary ? undefined : aui.threadListItem.getState().remoteId
    if (run) void askFollowUps(aui.message.getState().metadata, () => suggestFollowUps({ ...run, threadId }, messages))
  }
  const item = "text-muted-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm outline-none"
  return (
    <ActionBarMorePrimitive.Root>
      <ActionBarMorePrimitive.Trigger asChild>
        <button
          type="button"
          aria-label={t("更多")}
          className={cn(
            assistantActionClassName,
            "data-[state=open]:bg-black/[0.07] dark:data-[state=open]:bg-white/15",
          )}
        >
          <MoreHorizontal className="size-5" />
        </button>
      </ActionBarMorePrimitive.Trigger>
      <ActionBarMorePrimitive.Content
        side="bottom"
        align="end"
        sideOffset={6}
        className="bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 z-50 min-w-40 overflow-hidden rounded-xl border p-1.5"
      >
        {pages && !locked && <ActionBarMorePrimitive.Item onSelect={() => pages.open(messageId)}
          className={item}>
          <PlusIcon className="size-5" />{t("添加到页面")}
        </ActionBarMorePrimitive.Item>}
        {siteFeature("suggestions") && !automatic && canSuggest && <ActionBarMorePrimitive.Item onSelect={suggest} className={item}>
          <MessageCircleQuestionMarkIcon className="size-5" />{t("推荐追问")}<span className="text-xs">{t("会调用一次模型，可能计费")}</span>
        </ActionBarMorePrimitive.Item>}
        <ActionBarMorePrimitive.Item
          disabled={!canExport}
          onSelect={exportMarkdown}
          className={cn(item, "select-none")}
        >
          <Download className="size-5" />
          {t("导出为 Markdown")}
        </ActionBarMorePrimitive.Item>
      </ActionBarMorePrimitive.Content>
    </ActionBarMorePrimitive.Root>
  )
}

const BranchPicker: FC<{ className?: string }> = ({ className }) => {
  const t = useT()
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "text-muted-foreground inline-flex items-center text-sm font-semibold dark:text-[#b4b4b4]",
        className,
      )}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip={t("上一个版本")} className="text-[#b4b4b4]">
          <ChevronLeftIcon className="size-5" />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <BranchPickerPrimitive.Number />/<BranchPickerPrimitive.Count />
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip={t("下一个版本")} className="text-[#b4b4b4]">
          <ChevronRightIcon className="size-5" />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  )
}
