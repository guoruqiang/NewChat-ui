import { MessagePrimitive, ReadonlyThreadProvider, ThreadPrimitive, useAuiState } from "@assistant-ui/react"
import { useT } from "@/i18n"
import { activity } from "@/i18n/notices"
import { activeTask } from "@/runtime/tasks/active"
import type { TaskState } from "@/runtime/tasks/state"
import { getSession } from "@/lib/api/session"
import { sourceLink } from "@/lib/api/search"
import { cn } from "@/lib/utils"
import { mono } from "./surfaces"
import { TaskCard } from "./task-card"
import { phases } from "./agent-plan"

export function NestedMessage() {
  const t = useT()
  const role = useAuiState(s => s.message.role)
  return <MessagePrimitive.Root data-slot="aui_task-transcript-message" data-role={role}
    className="flex min-w-0 flex-col gap-1 text-xs leading-relaxed wrap-anywhere">
    <span className={cn(mono, "text-muted-foreground")}>{t(role === "user" ? "任务指令" : "子任务答复")}</span>
    <MessagePrimitive.Parts>
      {({ part }) => {
        if (part.type === "text") return <p className="whitespace-pre-wrap">{part.text}</p>
        if (part.type === "source" && part.sourceType === "url") {
          const source = sourceLink(part.url, part.title, getSession()?.apiKey)
          return source && <a className="underline" href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
        }
        if (part.type === "tool-call" && typeof part.result === "string")
          return <p className="text-muted-foreground max-h-36 overflow-auto whitespace-pre-wrap">{activity(part.result)}</p>
        return null
      }}
    </MessagePrimitive.Parts>
  </MessagePrimitive.Root>
}

export function AgentStatus({ task }: { task: TaskState }) {
  const t = useT()
  const messageId = useAuiState(s => s.message.id)
  const tasks = useAuiState(s => s.thread.tasks)
  const children = tasks.filter(item => item.messageId === messageId && !item.depth)
  const done = task.agents.filter(a => a.phase === "completed").length
  if (!children.length) return null
  return <section data-slot="job-progress" className="flex min-w-0 flex-col gap-2.5" aria-label={t("子任务进度")}>
    <span className="text-[13.5px] font-medium">{t("分工 · {done}/{total}", { done, total: children.length })}</span>
    {children.map(child => {
      const agent = task.agents.find(a => a.callId === child.id)
      if (!agent) return null
      const state = agent.phase === "completed" ? "done" : agent.phase === "running" ? "working"
        : agent.phase === "failed" || agent.phase === "interrupted" ? "failed" : agent.phase === "cancelled" ? "cancelled" : "waiting"
      return <TaskCard key={child.id} label={agent.task} meta={t(phases[agent.phase])} state={state}
        result={agent.error && activity(agent.error)}
        actions={!agent.ended && !task.ended && <button type="button" className="hover:underline"
          aria-label={t("停止“{name}”", { name: agent.task })}
          onClick={() => activeTask(task.id, getSession())?.scheduler.close(agent.id)}>{t("停止子任务")}</button>}>
        <ReadonlyThreadProvider messages={child.messages}>
          <ThreadPrimitive.Messages>{() => <NestedMessage />}</ThreadPrimitive.Messages>
        </ReadonlyThreadProvider>
      </TaskCard>
    })}
  </section>
}
