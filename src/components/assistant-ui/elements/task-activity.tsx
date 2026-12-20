import { useState } from "react"
import { useAuiState } from "@assistant-ui/react"
import { number, useT, type Phrase } from "@/i18n"
import { activity } from "@/i18n/notices"
import type { TaskState } from "@/runtime/tasks/state"
import { RunActivity, type RunActivityEntry } from "./run-activity"
import { AgentPlan, phases } from "./agent-plan"

const labels = {
  spawn_agent: "分派任务", send_input: "补充指令", wait_agent: "等待结果", close_agent: "停止子任务",
  update_plan: "更新计划", calculate: "计算器", count_text: "字数统计", web_run: "搜索网页",
  generate_image: "创建图像", edit_image: "创建图像",
} as const satisfies Record<string, Phrase>

export default function TaskActivity({ data }: { data: unknown }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const active = useAuiState(s => s.message.status?.type === "running")
  const task = data as TaskState
  const { steps, calls, events } = task
  const phase = !active && !task.ended ? "interrupted" : task.phase
  const running = phase === "running"
  const completed = steps.filter(s => s.phase === "completed").length
  const current = running && steps.find(s => s.phase === "running")?.title
  const entries: RunActivityEntry[] = []
  if (steps.length) entries.push({ id: "plan", kind: "commentary", label: "", content: <AgentPlan steps={steps} running={running} /> })
  for (const [index, event] of events.entries()) {
    const id = String(index)
    if (event.kind === "note" && event.text) {
      entries.push({ id, kind: "commentary", label: "", content: <p className="whitespace-pre-wrap">{activity(event.text)}</p> })
    }
    if (event.kind !== "call") continue
    const call = calls.find(c => c.id === event.callId)
    if (!call) continue
    const name = Object.hasOwn(labels, call.name) ? t(labels[call.name as keyof typeof labels]) : call.name
    entries.push({ id, kind: "tool", label: "", content:
      <div className="flex min-w-0 flex-col gap-1">
        <span>{name} · {t(phases[call.phase])}</span>
        {call.output && <p className="text-muted-foreground max-h-44 overflow-auto whitespace-pre-wrap text-xs">{activity(call.output)}</p>}
      </div>,
    })
  }
  const status = phase === "completed" ? "complete" : phase === "failed" ? "error" : phase === "input" ? "requires-action"
    : phase === "cancelled" ? "cancelled" : running ? "running" : "incomplete"
  const progress = steps.length ? t("{done}/{total} 步", { done: completed, total: steps.length }) : ""
  const label = [current || t(phase === "failed" && steps.length > completed ? "未完成" : phases[phase]), progress].filter(Boolean).join(" · ")
  const duration = task.ended && task.ended - task.started >= 1000 ? t("用时 {seconds} 秒", { seconds: number(Math.max(0, Math.round((task.ended - task.started) / 100) / 10)) }) : undefined
  return <RunActivity className="mb-2" status={status} statusLabel={label} open={open} onOpenChange={setOpen}
    durationLabel={duration} entries={entries}
    attention={task.ended && steps.length > completed
      ? <p className="text-muted-foreground text-sm">{t("还有 {n} 步未完成", { n: steps.length - completed })}</p> : null} />
}
