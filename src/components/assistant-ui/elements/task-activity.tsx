import { imageTools } from "@/lib/image-data"
import { ResearchReport } from "@/features/research/report"
import { ArtifactCards } from "@/features/artifacts/cards"
import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { SidePanelContext } from "@/components/layout/artifact-context"
import { useAuiState } from "@assistant-ui/react"
import { countLabel, translate, useT, type Phrase } from "@/i18n"
import { activity } from "@/i18n/notices"
import { clean, publicError, unfinished, type Phase, type TaskState } from "@/runtime/tasks/state"
import { requestText } from "@/runtime/model-adapter"
import { expireSession } from "@/features/auth/auth-store"
import { ApiError } from "@/lib/types"
import { useFeature } from "@/lib/chat-options"
import { readResult } from "@/features/runner/result"
import { unavailable } from "@/features/runner/fallback"
import { AgentPlan, phases, stepProgress } from "./agent-plan"
import { AgentStatus } from "./agent-status.aui"
import { ApprovalCard } from "./approval-card"
import { activeTask } from "@/runtime/tasks/active"
import { getSession } from "@/lib/api/session"
import { useReplyCollecting } from "@/lib/image-progress"
import { visibleText } from "./citations"
import TaskRecovery from "./task-recovery"
import { Sources, sourcesOf, Thinking, Thought, thoughtSeconds, useThoughtLabel } from "./thinking"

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

/** 生成中说明当前在做什么。没有正常完成时说明状态，有步骤时附上完成数量。 */
function taskLabel({ steps, calls, preset }: TaskState, phase: Phase, done: number, searching: boolean) {
  const busy = phase === "running" || phase === "waiting"
  const call = calls.findLast(c => !c.ended && c.name !== "update_plan")?.name
  const doing: Phrase = searching || call === "web_run" ? "正在搜索" : call && imageTools.includes(call) ? "正在生成图像"
    : call && Object.hasOwn(labels, call) ? labels[call as keyof typeof labels] : "思考中"
  const title = busy && steps.find(s => s.phase === "running")?.title ||
    translate(busy ? doing : phase === "failed" && steps.length > done ? "未完成" : phases[phase])
  return !steps.length ? title : title + " · " + (preset === "research" ? chapters : stepProgress)(done, steps.length)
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
      const result = await requestText({ session, model: task.model,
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

/** 暂停和进度询问收在详情里。暂停后要能直接继续，按钮显示在外面。 */
function TaskControls({ task }: { task: TaskState }) {
  const t = useT()
  const live = activeTask(task.id, getSession())
  if (!live || task.ended) return null
  const paused = task.phase === "paused"
  return <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
    {!task.question && <button type="button" autoFocus={paused} className="hover:bg-muted rounded-full border px-3 py-2"
      onClick={() => paused ? live.interaction.resume() : live.interaction.pause()}>
      {t(paused ? "继续任务" : "暂停任务")}
    </button>}
    {task.phase === "running" && <LastReceived />}
    {task.phase === "running" && <ProgressQuestion key={task.id} task={task} />}
    {paused && task.inFlight > 0 && <span>{t("仍有 {n} 个请求在途", { n: task.inFlight })}</span>}
  </div>
}

export default function TaskActivity({ data }: { data: unknown }) {
  const t = useT()
  const named = useThoughtLabel()
  const showPanel = useContext(SidePanelContext)
  const active = useAuiState(s => s.message.status?.type === "running")
  const parts = useAuiState(s => s.message.parts)
  const failed = useAuiState(s => s.message.status?.type === "incomplete" && s.message.status.reason === "error")
  const complete = useAuiState(s => s.message.status?.type === "complete")
  const collecting = useReplyCollecting(useAuiState(s => s.message.id))
  const task = data as TaskState
  const { calls, events } = task
  const live = active && activeTask(task.id, getSession())
  // 取回时任务在后端继续，本机保存的状态仍是中断。
  // v0.5.1 及以前，答案完整但有步骤没更新时也记为失败。显示时按现在的规则处理，不改写记录。
  const outdated = complete && task.phase === "failed" && !unfinished(task)
  const phase = active && collecting ? "running" : !active && !task.ended ? "interrupted" : outdated ? "completed" : task.phase
  const steps = outdated ? task.steps.map(s => s.phase === "completed" ? s : { ...s, phase: "interrupted" as const }) : task.steps
  const running = phase === "running"
  const answered = parts.some(p => p.type === "text" && !!p.text.trim()) && steps.every(s => s.phase === "completed")
  const busy = (running || phase === "waiting") && !answered
  const sources = sourcesOf(parts)
  const thought = events.findLastIndex(e => e.kind === "thought")
  const completed = steps.filter(s => s.phase === "completed").length
  const entries: { id: string; content: ReactNode }[] = []
  const attempted = calls.some(c => c.name === "run_code")
  let ran = false
  if (steps.length) entries.push({ id: "plan", content: task.preset === "research"
    ? <ResearchReport steps={steps} running={running} progress={chapters(completed, steps.length)} />
    : <AgentPlan steps={steps} running={running} finished={phase === "completed"} /> })
  if (task.agents.length) entries.push({ id: "agents", content: <>
    <AgentStatus task={task} />
    <button type="button" className="text-muted-foreground mt-2 text-xs hover:underline"
      onClick={() => showPanel(task.id)}>{t("在右侧栏查看")}</button>
  </> })
  for (const [index, event] of events.entries()) {
    const id = String(index)
    if (event.kind === "thought" && event.text) {
      entries.push({ id, content: <Thought text={event.text} active={busy && index === thought} /> })
    }
    if (event.kind === "note" && event.text) {
      entries.push({ id, content: <p className="whitespace-pre-wrap">{activity(event.text)}</p> })
    }
    if ((event.kind === "supplement" || event.kind === "question" || event.kind === "answer") && event.text) {
      const label = event.kind === "supplement" ? t("你已补充") : event.kind === "question" ? t("向你提问") : t("你已答复")
      entries.push({ id, content:
        <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{label} · </span>
          {event.kind === "answer" ? activity(event.text) : event.text}</p> })
    }
    if (event.kind === "lift") {
      entries.push({ id, content: <p className="text-muted-foreground">{t("已撤销限定")}</p> })
    }
    if (event.kind !== "call") continue
    const call = calls.find(c => c.id === event.callId)
    if (!call || ["update_plan", "spawn_agent", "wait_agent", "request_user_input"].includes(call.name) && call.phase !== "failed") continue
    const name = Object.hasOwn(labels, call.name) ? t(labels[call.name as keyof typeof labels]) : call.name
    const result = call.name === "run_code" && call.output ? readResult(call.output, getSession()?.apiKey) : undefined
    if (result && result.exitCode !== null) ran = true
    const title = `${name} · ${t(phases[call.phase])}`
    const output = call.output && call.name !== "wait_agent" && <p className="text-muted-foreground max-h-44 overflow-auto whitespace-pre-wrap text-xs">
      {call.name === "run_code" && (task.readOnly || call.phase === "completed") ? t("运行记录无效，无法显示。") : activity(visibleText(call.output))}
    </p>
    // 搜索原文很长，来源已另外列出，默认收起。失败时直接显示原因。
    const folded = call.name === "web_run" && call.phase === "completed" && !!output
    entries.push({ id, content:
      <div className="flex min-w-0 flex-col gap-1">
        {folded ? <details><summary className="cursor-pointer">{title}</summary>{output}</details> : <span>{title}</span>}
        {call.reusedFrom && <span className="text-xs">{t("已使用保存的结果")}</span>}
        {result ? <Suspense><TerminalBlock result={result} /></Suspense> : !folded && output}
      </div>,
    })
  }
  if (sources.size) entries.push({ id: "sources", content: <Sources sources={sources} /> })
  // 正文已经开始或任务已完成时，与普通回答显示一样。
  const settled = phase === "completed" || !busy && (running || phase === "waiting")
  const label = settled ? named(sources.size) : taskLabel(task, phase, completed, parts.some(p => p.type === "data" && p.name === "searching"))
  const worked = !!steps.length || !!calls.length
  // 没有步骤的问答出错时，错误栏已说明原因，不再重复写状态。
  const shown = !!entries.length || !settled && !failed
  return <div data-slot="run-activity" className="mb-2 flex min-w-0 flex-col gap-3 empty:hidden">
    {shown && <Thinking active={busy} label={label} full={worked}
      seconds={settled ? thoughtSeconds(task.started, task.answered) : undefined}>
      {!!entries.length && <>
        <ol className="flex min-w-0 flex-col gap-3 wrap-anywhere">
          {entries.map(({ id, content }) => <li key={id}>{content}</li>)}
        </ol>
        {live && running && worked && <TaskControls task={task} />}
      </>}
    </Thinking>}
    {shown && <span role="status" aria-atomic="true" className="sr-only">{label}</span>}
    {task.ended && !running && phase !== "completed" && steps.length > completed && <p className="text-muted-foreground text-sm">{task.preset === "research"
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
    {live && phase === "paused" && <TaskControls task={task} />}
    {attempted && task.readOnly ? <p className="text-muted-foreground text-xs">{t("导入的运行记录，未在本机执行。")}</p> :
      task.mode === "code" && (ran || !attempted && !!task.ended) && <p className="text-muted-foreground text-xs">
        {t(ran ? "已运行代码片段，未验证整个项目。" : "本次任务中，代码和测试均未运行。")}
      </p>}
    {!!task.artifacts?.length && <ArtifactCards files={task.artifacts} code={calls.some(c => c.name === "propose_change")} temporary={task.temporary} />}
  </div>
}
