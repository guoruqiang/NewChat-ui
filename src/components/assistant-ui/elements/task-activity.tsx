import { imageTools } from "@/lib/image-data"
import { ResearchReport } from "@/features/research/report"
import { ArtifactCards } from "@/features/artifacts/cards"
import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react"
import { SidePanelContext } from "@/components/layout/artifact-context"
import { useAui, useAuiState } from "@assistant-ui/react"
import { countLabel, number, translate, useT, type Phrase } from "@/i18n"
import { activity } from "@/i18n/notices"
import { clean, publicError, type TaskState } from "@/runtime/tasks/state"
import { requestText } from "@/runtime/model-adapter"
import { expireSession } from "@/features/auth/auth-store"
import { ApiError } from "@/lib/types"
import { useFeature } from "@/lib/chat-options"
import { readResult } from "@/features/runner/result"
import { unavailable } from "@/features/runner/fallback"
import { RunActivity, type RunActivityEntry } from "./run-activity"
import { AgentPlan, phases, stepProgress } from "./agent-plan"
import { AgentStatus } from "./agent-status.aui"
import { ApprovalCard } from "./approval-card"
import { activeTask } from "@/runtime/tasks/active"
import { getSession } from "@/lib/api/session"
import TaskRecovery from "./task-recovery"
import { stopCurrentTask } from "./task-controls"

const TerminalBlock = lazy(() => import("./terminal-block").catch(unavailable))
const labels = {
  run_code: "运行代码",
  request_user_input: "向你提问", spawn_agent: "分派任务", send_input: "补充指令", wait_agent: "等待结果", close_agent: "停止子任务",
  propose_change: "提出修改", list_files: "查看文件列表", read_file: "读取文件", write_file: "保存成果",
  update_plan: "更新计划", calculate: "计算器", count_text: "字数统计", web_run: "搜索网页",
  ...Object.fromEntries(imageTools.map(name => [name, "创建图像" as const])), view_image: "查看图片",
} as const satisfies Record<string, Phrase>

function chapters(done: number, total: number) {
  return total === 1 ? translate("已完成 {done}/1 章", { done }) : translate("已完成 {done}/{total} 章", { done, total })
}

export function taskLabel({ steps, phase, preset }: TaskState, done = steps.filter(s => s.phase === "completed").length) {
  const current = phase === "running" && steps.find(s => s.phase === "running")?.title
  const title = current || translate(phase === "failed" && steps.length > done ? "未完成" : phases[phase])
  if (!steps.length) return title
  if (preset !== "research") return title + " · " + stepProgress(done, steps.length)
  return (phase === "completed" ? "" : title + " · ") + chapters(done, steps.length)
}

function ProgressQuestion({ task }: { task: TaskState }) {
  const t = useT()
  const [enabled] = useFeature("statusAsk")
  const [answer, setAnswer] = useState<string | null>("")
  const [error, setError] = useState("")
  const request = useRef<AbortController>(null)
  useEffect(() => () => request.current?.abort(), [])
  if (!enabled) return null

  async function ask() {
    const session = getSession()
    if (!session || request.current || !activeTask(task.id, session)) return
    const controller = request.current = new AbortController()
    setAnswer(null)
    setError("")
    const prompt = "只根据以下状态简述任务进度，不推测结果。\n" + JSON.stringify({
      phase: task.phase, steps: task.steps.map(s => s.phase), agents: task.agents.map(a => a.phase), calls: task.calls.length,
    })
    try {
      const result = await requestText({ session, model: task.model, chat: task.protocol === "chat",
        threadId: task.temporary ? undefined : task.threadId }, prompt, "无法询问进度。", controller.signal)
      if (!controller.signal.aborted) setAnswer(clean(result, session))
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof ApiError && cause.status === 401) expireSession(session, undefined, cause)
      setAnswer("")
      setError(publicError(cause, session))
    } finally { request.current = null }
  }

  return <>
    <button type="button" className="hover:bg-muted rounded-full px-3 py-2"
      disabled={answer === null} onClick={ask}>{t(answer === null ? "正在询问…" : "请 AI 解释进度")}</button>
    {!answer && <span>{t("会调用一次模型，可能计费")}</span>}
    {answer && <p role="status" className="basis-full whitespace-pre-wrap">{answer}</p>}
    {error && <p role="alert" className="text-destructive basis-full">{activity(error)}</p>}
  </>
}

/** 最后收到内容的时间，不请求模型。刚收到时不显示，避免一直跳动。 */
function LastReceived() {
  const t = useT()
  const content = useAuiState(s => s.message.content)
  const [seconds, elapse] = useState(0)
  useEffect(() => {
    const received = Date.now()
    const timer = setInterval(() => elapse(Math.floor((Date.now() - received) / 1000)), 5000)
    return () => {
      clearInterval(timer)
      elapse(0)
    }
  }, [content])
  if (seconds < 10) return null
  return <span>{seconds < 60 ? t("{n} 秒前收到内容", { n: seconds }) : t("{n} 分钟前收到内容", { n: Math.floor(seconds / 60) })}</span>
}

export function TaskControls({ task, compact }: { task: TaskState; compact?: boolean }) {
  const t = useT()
  const aui = useAui()
  const live = activeTask(task.id, getSession())
  if (!live || task.ended) return null
  const paused = task.phase === "paused"
  return <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
    {!task.question && <button type="button" className="hover:bg-muted rounded-full border px-3 py-2"
      onClick={() => paused ? live.interaction.resume() : live.interaction.pause()}>
      {compact ? t(paused ? "继续" : "暂停") : t(paused ? "继续任务" : "暂停任务")}
    </button>}
    <button type="button" className="hover:bg-muted rounded-full px-3 py-2"
      onClick={() => stopCurrentTask(aui, task.id)}>{t(compact ? "停止" : "全部停止")}</button>
    {!compact && task.phase === "running" && <LastReceived />}
    {!compact && task.phase === "running" && <ProgressQuestion key={task.id} task={task} />}
    {!compact && paused && task.inFlight > 0 && <span>{t("仍有 {n} 个请求在途", { n: task.inFlight })}</span>}
  </div>
}

export default function TaskActivity({ data }: { data: unknown }) {
  const t = useT()
  const showPanel = useContext(SidePanelContext)
  const [open, setOpen] = useState(false)
  const active = useAuiState(s => s.message.status?.type === "running")
  const task = data as TaskState
  const { steps, calls, events } = task
  const live = active && activeTask(task.id, getSession())
  const phase = !active && !task.ended ? "interrupted" : task.phase
  const running = phase === "running"
  const completed = steps.filter(s => s.phase === "completed").length
  const entries: RunActivityEntry[] = []
  const attempted = calls.some(c => c.name === "run_code")
  let ran = false
  if (steps.length) entries.push({ id: "plan", kind: "commentary", label: "", content: task.preset === "research"
    ? <ResearchReport steps={steps} running={running} progress={chapters(completed, steps.length)} />
    : <AgentPlan steps={steps} running={running} /> })
  if (task.agents.length) entries.push({ id: "agents", kind: "tool", label: "", content: <>
    <AgentStatus task={task} />
    <button type="button" className="text-muted-foreground mt-2 text-xs hover:underline"
      onClick={() => showPanel(task.id)}>{t("在右侧栏查看")}</button>
  </> })
  for (const [index, event] of events.entries()) {
    const id = String(index)
    if (event.kind === "note" && event.text) {
      entries.push({ id, kind: "commentary", label: "", content: <p className="whitespace-pre-wrap">{activity(event.text)}</p> })
    }
    if ((event.kind === "supplement" || event.kind === "question" || event.kind === "answer") && event.text) {
      const label = event.kind === "supplement" ? t("你已补充") : event.kind === "question" ? t("向你提问") : t("你已答复")
      entries.push({ id, kind: "commentary", label: "", content:
        <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{label} · </span>
          {event.kind === "answer" ? activity(event.text) : event.text}</p> })
    }
    if (event.kind === "lift") {
      entries.push({ id, kind: "commentary", label: "", content: <p className="text-muted-foreground">{t("已撤销限定")}</p> })
    }
    if (event.kind !== "call") continue
    const call = calls.find(c => c.id === event.callId)
    if (!call || ["spawn_agent", "wait_agent", "request_user_input"].includes(call.name) && call.phase !== "failed") continue
    const name = Object.hasOwn(labels, call.name) ? t(labels[call.name as keyof typeof labels]) : call.name
    const result = call.name === "run_code" && call.output ? readResult(call.output, getSession()?.apiKey) : undefined
    if (result && result.exitCode !== null) ran = true
    entries.push({ id, kind: "tool", label: "", content:
      <div className="flex min-w-0 flex-col gap-1">
        <span>{name} · {t(phases[call.phase])}</span>
        {call.reusedFrom && <span className="text-xs">{t("已使用保存的结果")}</span>}
        {result ? <Suspense><TerminalBlock result={result} /></Suspense> :
          call.output && call.name !== "wait_agent" && <p className="text-muted-foreground max-h-44 overflow-auto whitespace-pre-wrap text-xs">
            {call.name === "run_code" && (task.readOnly || call.phase === "completed") ? t("运行记录无效，无法显示。") : activity(call.output)}
          </p>}
      </div>,
    })
  }
  const status = phase === "completed" ? "complete" : phase === "failed" ? "error" : phase === "input" ? "requires-action"
    : phase === "cancelled" ? "cancelled" : running ? "running" : "incomplete"
  const label = taskLabel({ ...task, phase }, completed)
  const duration = task.ended && task.ended - task.started >= 1000 ? t("用时 {seconds} 秒", { seconds: number(Math.max(0, Math.round((task.ended - task.started) / 100) / 10)) }) : undefined
  return <RunActivity className="mb-2" status={status} statusLabel={label} open={open} onOpenChange={setOpen}
    durationLabel={duration} entries={entries}
    attention={<>
      {task.ended && steps.length > completed && <p className="text-muted-foreground text-sm">{task.preset === "research"
        ? countLabel(steps.length - completed, "还有 1 章未完成", "还有 {n} 章未完成")
        : t("还有 {n} 步未完成", { n: steps.length - completed })}</p>}
      <TaskRecovery task={task} />
      {live && !task.ended && !!task.limits?.length && <div role="status" data-slot="task-limits"
        className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
        <span>{task.limits.includes("project") ? t("已按你的补充限定：只用本次附件，不再联网。") : t("已按你的补充限定：不再联网。")}</span>
        {!task.finalRound && <button type="button" className="hover:bg-muted rounded-full border px-3 py-1.5"
          onClick={() => live.interaction.lift()}>{t("撤销限定")}</button>}
      </div>}
      {live && task.question && <ApprovalCard key={task.question.id} taskId={task.id} question={task.question} />}
      {live && <TaskControls task={task} />}
    </>}>
    {attempted && task.readOnly ? <p className="text-muted-foreground text-xs">{t("导入的运行记录，未在本机执行。")}</p> :
      task.mode === "code" && (ran || !attempted && !!task.ended) && <p className="text-muted-foreground text-xs">
        {t(ran ? "已运行代码片段，未验证整个项目。" : "本次任务中，代码和测试均未运行。")}
      </p>}
    {!!task.artifacts?.length && <ArtifactCards files={task.artifacts} code={calls.some(c => c.name === "propose_change")} temporary={task.temporary} />}
  </RunActivity>
}
