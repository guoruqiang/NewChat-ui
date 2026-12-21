import { useEffect, useRef, useState } from "react"
import { ReadonlyThreadProvider, ThreadPrimitive, useAuiState } from "@assistant-ui/react"
import { CheckIcon, Loader2Icon, XIcon } from "lucide-react"
import { AgentPlan, phases } from "@/components/assistant-ui/elements/agent-plan"
import { NestedMessage } from "@/components/assistant-ui/elements/agent-status.aui"
import { mono, paper } from "@/components/assistant-ui/elements/surfaces"
import { Button } from "@/components/ui/button"
import { ArtifactCards } from "@/features/artifacts/cards"
import type { FileScope } from "@/features/artifacts/types"
import { useT } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { cn } from "@/lib/utils"
import { activeTask } from "@/runtime/tasks/active"
import { useThreadSummary } from "./use-thread-summary"

type Props = { scope: FileScope; target: { taskId?: string }; close(): void }

export default function SidePanel({ scope, target, close }: Props) {
  const t = useT()
  const panel = useRef<HTMLElement>(null)
  const { tasks, agents, artifacts, attachments, sources, changes, failed } = useThreadSummary(scope)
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
      {!!plan?.steps.length && <AgentPlan steps={plan.steps} running={plan.phase === "running"} />}
      {!!(agents.active.length + agents.done.length) && <section data-slot="subagent-list">
        <h3>{t("子智能体")}</h3>
        {(["active", "done"] as const).map(group => !!agents[group].length && <div key={group} className="flex flex-col gap-2 py-1">
          <h4 className="text-muted-foreground text-xs">{t(group === "active" ? "进行中 · {n}" : "已完成 · {n}", { n: agents[group].length })}</h4>
          {agents[group].map(agent => <AgentRow key={agent.messageId + agent.id} agent={agent} active={group === "active"} />)}
        </div>)}
      </section>}
      {!!artifacts.length && <section><h3>{t("输出内容")}</h3>
        <ArtifactCards files={artifacts} temporary={scope.temporary} />
      </section>}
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
      {agent.error && <p className="text-destructive mt-2 text-xs">{agent.error}</p>}
      {open && child && <div className="mt-3 space-y-2"><ReadonlyThreadProvider messages={child.messages}>
        <ThreadPrimitive.Messages>{() => <NestedMessage />}</ThreadPrimitive.Messages>
      </ReadonlyThreadProvider></div>}
    </details>
    {live && <button type="button" aria-label={t("停止分工“{name}”", { name: agent.task })}
      className="text-muted-foreground self-end text-xs hover:underline"
      onClick={() => live.scheduler.close(agent.id)}>{t("停止")}</button>}
  </div>
}
