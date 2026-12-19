import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  groupPartByType,
  useAui,
  useAuiEvent,
  useAuiState,
} from "@assistant-ui/react"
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
  MoreHorizontal,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
  Volume2,
} from "lucide-react"
import { lazy, Suspense, useRef, useState, type FC } from "react"
import { userText } from "@/app/chat-errors"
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
import { hostOf } from "../utils/href"
import { useAttachmentBlocked } from "./attachment-state"
import { MarkdownText } from "./deferred-markdown"
import { Reasoning, ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./reasoning.aui"
import { TooltipIconButton } from "./tooltip-icon-button"
import { useSwitchInput } from "./thread-switch"
import { previewNotice } from "@/lib/api/image-preview"

type ThreadProps = { signedIn: boolean; expired?: boolean; temporary?: boolean }

const GeneratedImage = lazy(() => import("./generated-image"))

export function Thread({ signedIn, expired, temporary }: ThreadProps) {
  const empty = useAuiState((s) => !s.thread.messages.length && (!s.thread.isLoading || s.threads.isLoading))
  const mobile = useMediaQuery("(max-width: 767px), (hover: none), (any-pointer: coarse)", {})
  return (
    <ThreadPrimitive.Root className="flex h-full flex-col items-stretch bg-white px-4 text-[#0d0d0d] dark:bg-black dark:text-[#ececec]">
      {/* 欢迎页和历史页共用同一个输入框，切换时保留焦点、输入法和待提交的文字。 */}
      <ThreadPrimitive.Viewport
        className={empty
          ? "chat-empty flex grow flex-col items-center justify-center px-4"
          : "chat-viewport flex grow flex-col gap-8 overflow-y-scroll pt-16"}
      >
        {!empty && (
          <>
            <AuiIf condition={(s) => s.thread.isLoading && !s.threads.isLoading}>
              <p role="status" className="text-muted-foreground my-auto py-4 text-center text-sm">
                正在加载对话…
              </p>
            </AuiIf>
            <ThreadPrimitive.Messages>
              {({ message }) => {
                if (message.composer.isEditing) return <EditComposer />
                if (message.role === "user") return <UserMessage mobile={mobile} />
                return <AssistantMessage />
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
          <Composer signedIn={signedIn} />
          {!empty && (
            <p className="text-center text-xs text-[#5d5d5d] dark:text-[#afafaf]">
              {temporary ? "临时消息不会写入本机历史。退出或刷新会清除这些消息。" : `${site.name} 也可能会犯错。请核查重要信息。`}
            </p>
          )}
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  )
}

function EmptyState({ signedIn, expired, temporary }: ThreadProps) {
  const { current } = useProjects()
  return (
    <>
      <h1 className="text-center text-2xl leading-7 font-normal text-[#0d0d0d] dark:text-[#ececec]">
        {temporary ? "临时聊天" : current?.name ?? "我们从哪里开始？"}
      </h1>
      {temporary && <p className="text-muted-foreground text-center text-sm">
        消息和附件仅在本页保留，退出或刷新后清除。提问仍会发送给所选服务。
      </p>}
      {!signedIn && <LoginExpired expired={expired} />}
    </>
  )
}

function Composer({ signedIn }: { signedIn: boolean }) {
  const aui = useAui()
  const login = useLogin()
  const input = useRef<HTMLTextAreaElement>(null)
  const { inputProps, deferSubmit } = useSwitchInput(input)
  useAuiEvent("composer.attachmentAdd", () => input.current?.focus({ preventScroll: true }))
  const attachmentBlocked = useAttachmentBlocked()
  const modelReady = useAuiState((s) => !!s.modelContext.modelName) && !attachmentBlocked
  // 回车走表单，发送按钮直接调用 composer。原样重发失败的提问时，复用原消息与附件。
  function beforeSend(event: React.SyntheticEvent) {
    if (deferSubmit(event)) return
    const { text, attachments } = aui.composer.getState()
    if (!signedIn || !modelReady) {
      event.preventDefault()
      if (!signedIn && text.trim()) login()
      return
    }
    const { messages, isRunning, isDisabled, capabilities } = aui.thread.getState()
    const last = messages.at(-1)
    if (
      !isRunning && !isDisabled && capabilities.reload &&
      last?.role === "assistant" && last.status.type === "incomplete" && last.status.reason === "error" &&
      text && !attachments.length && text === userText(messages)
    ) {
      event.preventDefault()
      aui.composer.setText("")
      aui.thread.message({ id: last.id }).reload()
    }
  }
  return (
    <ComposerPrimitive.AttachmentDropzone asChild>
      <ComposerPrimitive.Root
        onSubmit={beforeSend}
        className="chat-composer group/composer flex w-full flex-col rounded-[28px] border border-[#e5e5e5] bg-white px-2 py-2 focus-within:border-[#d0d0d0] data-[dragging=true]:border-dashed data-[dragging=true]:border-foreground/60 dark:border-transparent dark:bg-[#212121] dark:focus-within:border-transparent"
      >
        <ComposerAttachments />
        {signedIn && <ComposerMode />}
        <div className="flex items-end gap-1">
          <ComposerMenu signedIn={signedIn} />
          <ComposerPrimitive.Input
            {...inputProps}
            ref={input}
            autoFocus
            data-chat-input
            placeholder="输入问题"
            aria-label="输入问题"
            rows={1}
            addAttachmentOnPaste
            enterKeyHint="send"
            className="max-h-52 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 pr-2 pl-1 text-base text-[#0d0d0d] outline-none placeholder:text-muted-foreground dark:text-[#ececec]"
          />
          <div className="flex min-w-0 shrink items-center gap-1">
            <ModelPicker signedIn={signedIn} />
            <ComposerPrimaryAction signedIn={signedIn} modelReady={modelReady} beforeSend={beforeSend} />
          </div>
        </div>
      </ComposerPrimitive.Root>
    </ComposerPrimitive.AttachmentDropzone>
  )
}

const primaryAction =
  "flex size-9 items-center justify-center rounded-full bg-[#0d0d0d] text-white transition-opacity disabled:opacity-30 dark:bg-white dark:text-black"

function VoiceModeButton() {
  // 后端支持实时语音后，在 useLocalRuntime 的 adapters.voice 接入，并在这里连接会话。
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} className="rounded-full" />}>
          <button
            type="button"
            aria-label="语音模式"
            aria-description="暂未开放"
            disabled
            className="pointer-events-none flex size-9 items-center justify-center rounded-full bg-[#0d0d0d] text-white opacity-30 hover:bg-[#0d0d0d] dark:bg-white dark:text-black dark:hover:bg-white"
          >
            <AudioLines className="size-5" />
          </button>
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="top">暂未开放</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function ComposerPrimaryAction({ signedIn, modelReady, beforeSend }: {
  signedIn: boolean
  modelReady: boolean
  beforeSend(event: React.SyntheticEvent): void
}) {
  const running = useAuiState((s) => s.thread.isRunning || !!s.composer.submission)
  const empty = useAuiState((s) => !s.composer.text.trim() && s.composer.attachments.length === 0)
  const dictating = useAuiState((s) => s.composer.dictation != null)
  if (running) {
    return (
      <ComposerPrimitive.Cancel className={primaryAction} aria-label="停止生成">
        <div className="size-2.5 rounded-[2px] bg-current" />
      </ComposerPrimitive.Cancel>
    )
  }
  if (dictating) {
    return (
      <ComposerPrimitive.StopDictation className={primaryAction} aria-label="停止语音输入">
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
              tooltip="语音输入"
              side="top"
              aria-label="语音输入"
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
          aria-label="发送"
          className={primaryAction}
          disabled={empty || !modelReady}
          onClick={beforeSend}
        >
          <ArrowUpIcon className="size-6" />
        </ComposerPrimitive.Send>
      ) : (
        <button type="submit" className={primaryAction} disabled={empty} aria-label="发送" title="登录后发送">
          <ArrowUpIcon className="size-6" />
        </button>
      )}
    </>
  )
}

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip="滚到底部"
        className="bg-background absolute -top-10 z-10 size-9 self-center rounded-full border p-2 disabled:invisible dark:border-white/15 dark:bg-[#2a2a2a]"
      >
        <ChevronDownIcon className="size-5" />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  )
}

const assistantActionClassName =
  "flex size-8 items-center justify-center rounded-lg text-[#5d5d5d] transition-colors hover:bg-black/[0.07] hover:text-[#5d5d5d] dark:text-[#cdcdcd] dark:hover:bg-white/15 dark:hover:text-[#cdcdcd]"

function CopyButton() {
  const copied = useAuiState((s) => s.message.isCopied)
  return (
    <ActionBarPrimitive.Copy asChild>
      <TooltipIconButton tooltip={copied ? "已复制" : "复制"} side="top" className={assistantActionClassName}>
        {copied ? <CheckIcon className="size-5" /> : <CopyIcon className="size-5" />}
      </TooltipIconButton>
    </ActionBarPrimitive.Copy>
  )
}

function UserMessage({ mobile }: { mobile: boolean }) {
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
        <MessagePrimitive.Parts />
      </div>
      <div className="flex items-center gap-0.5">
        <ActionBarPrimitive.Root
          hideWhenRunning={!mobile}
          autohide={mobile || focused ? "never" : "always"}
          autohideFloat="single-branch"
          className={cn("flex items-center", !mobile && "only:absolute only:top-full only:right-0")}
        >
          <CopyButton />
          <ActionBarPrimitive.Edit asChild>
            <TooltipIconButton tooltip="编辑" side="top" className={assistantActionClassName}>
              <PencilIcon className="size-5" />
            </TooltipIconButton>
          </ActionBarPrimitive.Edit>
        </ActionBarPrimitive.Root>
        <BranchPicker className="h-8" />
      </div>
    </MessagePrimitive.Root>
  )
}

const EditComposer: FC = () => {
  const blocked = useAttachmentBlocked()
  return (
    <ComposerPrimitive.Root
      onSubmit={(event) => {
        if (blocked) event.preventDefault()
      }}
      className="mx-auto flex w-full max-w-3xl flex-col justify-end gap-1 rounded-3xl bg-[#e9e9e9]/50 dark:bg-[#323232]"
    >
      <ComposerAttachments className="mx-3 mt-3" />
      <ComposerPrimitive.Input
        autoFocus
        aria-label="编辑问题"
        className="text-foreground flex h-8 max-h-[min(40dvh,13rem)] w-full resize-none bg-transparent p-5 pb-0 outline-none dark:text-white"
      />

      <div className="m-3 mt-2 flex items-center justify-center gap-2 self-end">
        <ComposerPrimitive.Cancel className="bg-background text-foreground hover:bg-muted rounded-full px-3 py-2 text-sm font-semibold dark:bg-zinc-900 dark:text-white dark:hover:bg-zinc-800">
          取消
        </ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send
          disabled={blocked}
          className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-full px-3 py-2 text-sm font-semibold dark:bg-white dark:text-black dark:hover:bg-white/90"
        >
          重新发送
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  )
}

const messageGroupBy = groupPartByType({ reasoning: ["group-reasoning"], source: ["group-sources"] })

const AssistantMessage: FC = () => (
  <MessagePrimitive.Root data-role="assistant" className="relative mx-auto flex w-full max-w-3xl flex-col">
    <div className="min-w-0 wrap-anywhere text-[#0d0d0d] dark:text-[#ececec]">
      <MessagePrimitive.GroupedParts groupBy={messageGroupBy}>
        {({ part, children }) => {
          switch (part.type) {
            case "text":
              return <MarkdownText />
            case "reasoning":
              return <Reasoning {...part} />
            case "image":
              return <Suspense><GeneratedImage image={part.image} /></Suspense>
            case "group-sources":
              return <div role="group" aria-label="来源" className="mt-2 flex flex-wrap gap-2">{children}</div>
            case "source":
              return part.sourceType === "url" && /^https?:\/\//i.test(part.url) && hostOf(part.url) ? (
                <a href={part.url} target="_blank" rel="noopener noreferrer" title={part.url}
                  className="bg-muted hover:bg-accent inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1 text-xs">
                  <span className="truncate">{part.title || hostOf(part.url)}</span> ↗
                </a>
              ) : null
            case "data":
              if (part.name !== "activity" || typeof part.data !== "string") return null
              if (part.data === previewNotice) return <Suspense><GeneratedImage /></Suspense>
              if ((part.data.startsWith("正在搜索：") || part.data === "正在生成图像") && part.status.type !== "running") return null
              return <p role="status" className="text-muted-foreground mt-1 text-sm">{part.data}</p>
            case "group-reasoning": {
              const running = part.status.type === "running"
              return (
                <ReasoningRoot streaming={running} variant="ghost" className="mb-2">
                  <ReasoningTrigger
                    active={running}
                    label={running ? "正在思考" : "思考过程"}
                    className="gap-1 text-[#5d5d5d] hover:text-[#0d0d0d] dark:text-[#afafaf] dark:hover:text-[#ececec]"
                  />
                  <ReasoningContent aria-busy={running} className="text-[#5d5d5d] dark:text-[#afafaf]">
                    <ReasoningText className="my-1 border-l-2 py-0 ps-4">{children}</ReasoningText>
                  </ReasoningContent>
                </ReasoningRoot>
              )
            }
            case "indicator":
              return (
                <span className="animate-pulse motion-reduce:animate-none" aria-label="正在回复">
                  ●
                </span>
              )
            default:
              return null
          }
        }}
      </MessagePrimitive.GroupedParts>
      <ChatError />
    </div>
    <div className="-ml-2 flex items-center pt-1">
      <ActionBarPrimitive.Root hideWhenRunning className="flex items-center">
        <CopyButton />
        <AuiIf condition={(s) => s.thread.capabilities.speech}>
          <ReadAloud />
        </AuiIf>
        <ActionBarPrimitive.Reload asChild>
          <TooltipIconButton tooltip="重新生成" side="top" className={assistantActionClassName}>
            <RefreshCwIcon className="size-5" />
          </TooltipIconButton>
        </ActionBarPrimitive.Reload>
        <AssistantMore />
      </ActionBarPrimitive.Root>
      <BranchPicker className="ml-1" />
    </div>
  </MessagePrimitive.Root>
)

function ReadAloud() {
  const speaking = useAuiState(s => s.message.speech != null)
  return speaking ? (
    <ActionBarPrimitive.StopSpeaking asChild>
      <TooltipIconButton tooltip="停止朗读" side="top" className={assistantActionClassName}>
        <SquareIcon className="size-4 fill-current" />
      </TooltipIconButton>
    </ActionBarPrimitive.StopSpeaking>
  ) : (
    <ActionBarPrimitive.Speak asChild>
      <TooltipIconButton tooltip="朗读" side="top" className={assistantActionClassName}>
        <Volume2 className="size-5" />
      </TooltipIconButton>
    </ActionBarPrimitive.Speak>
  )
}

function AssistantMore() {
  const { canExport, exportMarkdown } = useExportMarkdown()
  return (
    <ActionBarMorePrimitive.Root>
      <ActionBarMorePrimitive.Trigger asChild>
        <button
          type="button"
          aria-label="更多"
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
        <ActionBarMorePrimitive.Item
          disabled={!canExport}
          onSelect={exportMarkdown}
          className="text-muted-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm outline-none select-none"
        >
          <Download className="size-5" />
          导出为 Markdown
        </ActionBarMorePrimitive.Item>
      </ActionBarMorePrimitive.Content>
    </ActionBarMorePrimitive.Root>
  )
}

const BranchPicker: FC<{ className?: string }> = ({ className }) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "text-muted-foreground inline-flex items-center text-sm font-semibold dark:text-[#b4b4b4]",
        className,
      )}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip="上一个版本" className="text-[#b4b4b4]">
          <ChevronLeftIcon className="size-5" />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <BranchPickerPrimitive.Number />/<BranchPickerPrimitive.Count />
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip="下一个版本" className="text-[#b4b4b4]">
          <ChevronRightIcon className="size-5" />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  )
}
