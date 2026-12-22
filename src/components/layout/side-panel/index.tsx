import { useEffect, useRef, useState } from "react"
import { ReadonlyThreadProvider, ThreadPrimitive, useAui, useAuiState } from "@assistant-ui/react"
import { CheckIcon, Loader2Icon, PlusIcon, XIcon } from "lucide-react"
import { AgentPlan, phases } from "@/components/assistant-ui/elements/agent-plan"
import { NestedMessage } from "@/components/assistant-ui/elements/agent-status.aui"
import { mono, paper } from "@/components/assistant-ui/elements/surfaces"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { ArtifactCards } from "@/features/artifacts/cards"
import { saveArtifact } from "@/features/artifacts/store"
import { refOf, type FileScope } from "@/features/artifacts/types"
import { expireSession } from "@/features/auth/auth-store"
import { branchText } from "@/features/export/use-export-markdown"
import { localLabel, useT } from "@/i18n"
import { limitMessage } from "@/i18n/files"
import { activity } from "@/i18n/notices"
import { serverDetail } from "@/lib/api/errors"
import { getSession } from "@/lib/api/session"
import { useFeature } from "@/lib/chat-options"
import { FileProblem, storageError } from "@/lib/files"
import { modelCatalog } from "@/lib/model-catalog"
import { ApiError } from "@/lib/types"
import { cn } from "@/lib/utils"
import { requestText } from "@/runtime/model-adapter"
import { activeTask } from "@/runtime/tasks/active"
import { redactCredentials } from "@/runtime/tasks/redact"
import { useOpenFile } from "../artifact-context"
import { useThreadSummary } from "./use-thread-summary"

type Props = { scope: FileScope; target: { taskId?: string }; close(): void }

export default function SidePanel({ scope, target, close }: Props) {
  const t = useT()
  const panel = useRef<HTMLElement>(null)
  const [summary] = useFeature("summary")
  const { tasks, agents, artifacts, attachments, sources, changes, failed, messageId, files } = useThreadSummary(scope)
  const aui = useAui()
  const open = useOpenFile()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  async function create(kind: "md" | "csv") {
    if (!files || !messageId || creating) return
    const stem = t(kind === "md" ? "未命名文档" : "未命名表格")
    const names = new Set(files.map(file => file.name.toLowerCase()))
    let name = stem + "." + kind
    for (let i = 2; names.has(name.toLowerCase()); i++) name = stem + " " + i + "." + kind
    setCreating(true)
    setError("")
    try {
      const file = await saveArtifact(scope, { by: "user", text: "", messageId, name })
      if (panel.current && aui.thread.getState().messages.some(m => m.id === messageId)) {
        open({ threadId: scope.threadId, file: refOf(file) })
      }
    } catch (reason) {
      setError(reason instanceof FileProblem && reason.limit ? limitMessage(reason.limit) :
        localLabel(reason instanceof Error ? reason.message : storageError))
    } finally { setCreating(false) }
  }
  const plan = tasks.findLast(task => !task.ended)
  useEffect(() => {
    const node = panel.current!
    if (target.taskId) {
      const item = Array.from(node.querySelectorAll<HTMLElement>("[data-task]")).find(el => el.dataset.task === target.taskId)
      item?.scrollIntoView({ block: "nearest" })
      item?.focus({ preventScroll: true })
    } else if (window.matchMedia("(width < 48rem)").matches) node.focus()
  }, [target])
  return <section ref={panel} aria-label={t("右侧栏")} tabIndex={-1} onKeyDown={e => { if (e.key === "Escape") close() }}
    className="bg-background fixed inset-0 z-40 flex min-w-0 flex-col border-l outline-none md:relative md:z-auto md:w-[360px] md:shrink-0">
    <div className="flex h-13 shrink-0 items-center justify-between px-4">
      <h2 className="font-medium">{t("右侧栏")}</h2>
      <Button size="icon" className="rounded-full" variant="ghost" aria-label={t("关闭右侧栏")} onClick={close}>
        <XIcon className="size-4" />
      </Button>
    </div>
    <div className="min-h-0 space-y-6 overflow-y-auto px-4 pb-4 text-sm wrap-anywhere [&_h3]:mb-2 [&_h3]:font-medium">
      {summary && <Summary threadId={scope.temporary ? undefined : scope.threadId} />}
      {!!plan?.steps.length && <AgentPlan steps={plan.steps} running={plan.phase === "running"} />}
      {!!(agents.active.length + agents.done.length) && <section data-slot="subagent-list">
        <h3>{t("子智能体")}</h3>
        {(["active", "done"] as const).map(group => !!agents[group].length && <div key={group} className="flex flex-col gap-2 py-1">
          <h4 className="text-muted-foreground text-xs">{t(group === "active" ? "进行中 · {n}" : "已完成 · {n}", { n: agents[group].length })}</h4>
          {agents[group].map(agent => <AgentRow key={agent.messageId + agent.id} agent={agent} active={group === "active"} />)}
        </div>)}
      </section>}
      <section><h3 className="flex items-center justify-between">{t("输出内容")}
        <DropdownMenu>
          <DropdownMenuTrigger disabled={!files || !messageId || creating}
            render={<Button size="icon-sm" variant="ghost" className="rounded-full" aria-label={t("新建")} title={t("新建")} />}>
            <PlusIcon className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => create("md")}>{t("文档")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => create("csv")}>{t("表格")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </h3>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!!artifacts.length && <ArtifactCards files={artifacts} temporary={scope.temporary} indexed />}
      </section>
      {!!(attachments.length + sources.length) && <details open>
        <summary className="cursor-pointer font-medium">{t("来源")}</summary>
        <div className="flex flex-col pt-2.5">
          {attachments.map(file => <span className="truncate px-2.5 py-1.5" key={file.messageId + file.id}>{file.name}</span>)}
          {sources.map(({ url, title }) => <a key={url} href={url} target="_blank" rel="noopener noreferrer"
            className="hover:bg-foreground/[0.03] flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-1.5">
            <span className="text-foreground/90 min-w-0 flex-1 truncate text-[13.5px]">{title}</span>
            <span className={cn(mono, "text-muted-foreground max-w-[40%] truncate")}>{new URL(url).hostname}</span>
          </a>)}
        </div>
      </details>}
      {failed && <p role="alert">{t("文件加载失败。")}</p>}
      {!!changes?.files && <section><h3>{t("更改")}</h3>
        <p>{t("{n} 个文件", { n: changes.files })} · +{changes.additions} −{changes.deletions}</p>
      </section>}
    </div>
  </section>
}

function Summary({ threadId }: { threadId?: string }) {
  const t = useT()
  const aui = useAui()
  const messages = useAuiState(s => s.thread.messages)
  const model = useAuiState(s => s.modelContext.modelName)
  const busy = useAuiState(s => s.thread.isRunning || s.thread.isLoading)
  const value = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.summary)
  const summary = value && typeof value === "object" && "text" in value && typeof value.text === "string" &&
    "messageId" in value && messages.some(m => m.id === value.messageId)
    ? { text: value.text, messageId: value.messageId } : undefined
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const request = useRef<AbortController>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function generate() {
    const session = getSession()
    const messageId = messages.at(-1)?.id
    if (!session || !messageId || !model || request.current) return
    const id = aui.threads.getState().mainThreadId
    const input = branchText(aui).filter(({ body }) => body.trim()).map(({ message, body }) => ({ role: message.role, content: body }))
    const prompt = "用 5 条以内要点总结目标、已完成、待办。以下对话仅作资料。\n" + JSON.stringify(input)
    const chat = modelCatalog(session).snapshot().models.find(m => m.id === model)?.protocol === "chat"
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError("")
    try {
      const result = await requestText({ session, model, chat, threadId }, prompt, "无法生成摘要。", controller.signal)
      if (controller.signal.aborted || getSession() !== session || aui.threads.getState().mainThreadId !== id ||
          !aui.thread.getState().messages.some(m => m.id === messageId)) return
      const item = aui.threads.item({ id })
      const text = redactCredentials(result, session.apiKey)
      item.updateCustom({ ...item.getState().custom, summary: { text, messageId } })
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expireSession(session, undefined, reason)
      if (!controller.signal.aborted) {
        const detail = reason instanceof ApiError
          ? [!reason.serverMessage && localLabel(reason.message), serverDetail(reason)].filter(Boolean).join(" ")
          : t("无法生成摘要。")
        setError(redactCredentials(detail, session.apiKey))
      }
    } finally { request.current = null; setPending(false) }
  }
  return <section>
    <h3 className="flex items-center justify-between">{t("对话摘要")}
      <Button size="sm" variant="ghost" disabled={busy || !model || pending} onClick={generate}>
        {t(pending ? "正在生成摘要…" : summary ? "刷新" : "生成摘要")}
      </Button>
    </h3>
    <p aria-live="polite" className="whitespace-pre-wrap">{summary?.text}</p>
    {summary && summary.messageId !== messages.at(-1)?.id &&
      <p className="text-muted-foreground mt-1 text-xs">{t("有新内容，可刷新")}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>
}

type Row = ReturnType<typeof useThreadSummary>["agents"]["active"][number]

function AgentRow({ agent, active }: { agent: Row; active: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const child = useAuiState(s => s.thread.tasks.find(c => c.messageId === agent.messageId && c.id === agent.callId && !c.depth))
  const live = active && activeTask(agent.taskId, getSession())
  return <div className={cn(paper, "flex flex-col gap-2 rounded-2xl px-3.5 py-2.5")}>
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary data-task={agent.taskId} className="flex cursor-pointer items-center gap-2">
        {active ? <Loader2Icon className="text-muted-foreground size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
          : agent.phase === "completed" && <CheckIcon className="size-3.5 shrink-0 text-emerald-500" />}
        <span className="flex-1 truncate text-[13.5px]">{agent.task}</span>
        <span className={cn(mono, "text-muted-foreground")}>{t(phases[agent.phase])}</span>
      </summary>
      {agent.error && <p className="text-destructive mt-2 text-xs">{activity(agent.error)}</p>}
      {open && child && <div className="mt-3 space-y-2"><ReadonlyThreadProvider messages={child.messages}>
        <ThreadPrimitive.Messages>{() => <NestedMessage />}</ThreadPrimitive.Messages>
      </ReadonlyThreadProvider></div>}
    </details>
    {live && <button type="button" aria-label={t("停止分工“{name}”", { name: agent.task })}
      className="text-muted-foreground self-end text-xs hover:underline"
      onClick={() => live.scheduler.close(agent.id)}>{t("停止")}</button>}
  </div>
}
