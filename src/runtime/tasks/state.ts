import type { ArtifactRef } from "@/features/artifacts/types"
import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import type { ChatDelta, ChatRequest, Session, TaskMode } from "@/lib/types"
import type { Project } from "@/lib/projects"
import type { ThreadMessage } from "@assistant-ui/react"
import { ApiError } from "@/lib/types"

export const limits = {
  mainRounds: 24, requests: 60, parallel: 3, agents: 8, childRounds: 8, callsPerRound: 8,
  idleMs: 120_000, taskMs: 30 * 60_000, artifactBytes: 2 * 1024 * 1024,
  outputBytes: 4 * 1024 * 1024, streamBytes: 32 * 1024 * 1024,
}

export type Phase = "waiting" | "running" | "input" | "paused" | "interrupted" | "completed" | "failed" | "cancelled"
export type Step = { id: string; title: string; phase: Phase; resultCallId?: string }
export type Invocation = {
  id: string; name: string; stepId?: string; started: number; ended?: number
  phase: Phase; output?: string; signature?: string; reusedFrom?: string
}
export type Agent = {
  id: string; callId: string; task: string; inputs: string[]; sourceIds: string[]
  phase: Phase; created: number; started?: number; ended?: number; answer: string
  sources: { url: string; title: string }[]; calls: Invocation[]; error?: string
}
export type TaskEvent = {
  at: number; kind: "start" | "request" | "plan" | "call" | "result" | "note" | "end" | "supplement" | "answer" | "question"
  callId?: string; stepId?: string; text?: string; scope?: string
}
export type TaskInput = {
  target?: ArtifactRef
  persistent?: boolean
  recovery?: import("./recovery").Recovery
  mode: TaskMode; session: Session; threadId: string; messageId: string; request: ChatRequest
  messages: readonly ThreadMessage[]; project?: Project; temporary: boolean
}
export type TaskState = {
  id: string; mode: TaskMode; account: string; keyId: string; threadId: string; messageId: string
  parentId: string; projectId?: string; files: string[]; model: string; effort?: string; protocol: "chat" | "responses"
  enabled: NonNullable<ChatRequest["enabledTools"]>; required: NonNullable<ChatRequest["requiredTools"]>
  started: number; ended?: number; phase: Phase; requests: number; outputBytes: number
  target?: ArtifactRef; artifacts?: ArtifactRef[]
  temporary?: boolean; storageFailed?: boolean; readOnly?: boolean; resumedFrom?: string; scope?: string; uncertain?: string[]
  question?: import("./interaction").Decision; denied: string[]; inFlight: number; finalRound?: boolean
  steps: Step[]; calls: Invocation[]; events: TaskEvent[]; agents: Agent[]
}

// 只保留可公开的结果和绑定标识。密钥、协议回放、推理内容、原始参数和 AbortSignal 均留在执行栈。
export function initialState(input: TaskInput): TaskState {
  const { mode, request, project, messages, session, messageId, threadId } = input
  const started = Date.now()
  return {
    id: crypto.randomUUID(), mode, target: input.target, temporary: input.temporary, messageId, threadId, started,
    account: session.accountId, keyId: session.keyId ?? session.accountId, projectId: project?.id,
    parentId: messages.at(-1)?.id ?? "",
    files: [
      ...(messages.at(-1)?.attachments ?? []).map(f => f.id),
      ...(project?.review ? [] : project?.files ?? []).map(f => f.fileId ?? clean(f.name, session)),
    ],
    model: request.model, effort: request.effort, protocol: request.protocol ?? "responses",
    enabled: [...request.enabledTools ?? []], required: [...request.requiredTools ?? []],
    phase: "waiting", denied: [], inFlight: 0, requests: 0, outputBytes: 0, steps: [], calls: [], agents: [], events: [{ at: started, kind: "start" }],
  }
}

export function redactQuery(text: string) {
  return text.replace(/([?&#](?:api[-_]?key|(?:access|refresh|id)[-_]?token|token|authorization|password)=)[^&#\s"'<>\\)]+/gi, "$1[已隐藏]")
}

export function clean(text: string, session: Session) {
  return redactQuery(session.apiKey ? text.replaceAll(session.apiKey, "[已隐藏]") : text)
    .replace(/\bsk-[A-Za-z0-9._/+=-]+/gi, "[已隐藏]")
    .replace(/Bearer\s+[\w.+/=-]+/gi, "Bearer [已隐藏]")
}

// 引用来自工具或上游的结构化字段，不经过正文脱敏。含凭据的链接直接舍弃，保留安全网址的正常查询参数。
export function publicSource(source: NonNullable<ChatDelta["source"]>, session: Session) {
  if (!URL.canParse(source.url)) return
  const url = new URL(source.url)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return
  const sensitive = /^(?:api[-_]?key|(?:access|refresh|id)[-_]?token|token|authorization|password)$/i
  if ([...url.searchParams.keys()].some(name => sensitive.test(name))) return
  try {
    const decoded = decodeURIComponent(source.url)
    if (clean(decoded, session) !== decoded || clean(source.url, session) !== source.url) return
  } catch { return }
  return { url: source.url, title: clean(source.title, session) }
}

export function budgetError() {
  return new ApiError("server", "已达到任务上限，有步骤尚未完成。")
}

export function publicError(error: unknown, session: Session) {
  if (!(error instanceof ApiError)) return "网络连接中断，请检查网络后重试。"
  const detail = error.serverMessage && !error.message.includes(error.serverMessage) ? " " + error.serverMessage : ""
  return clean((error.status ? "HTTP " + error.status + " " : "") + error.message + detail, session).slice(0, 600)
}

export function partFor(call: Invocation): ThreadAssistantMessagePart {
  const args: Record<string, string> = call.stepId ? { stepId: call.stepId } : {}
  return {
    type: "tool-call", toolCallId: call.id, toolName: call.name, args, argsText: JSON.stringify(args),
    result: call.output, isError: call.ended !== undefined && call.phase !== "completed",
  }
}

export function finishState(state: TaskState, phase: Phase, detail?: string) {
  const ended = Date.now()
  state.phase = phase
  state.ended = ended
  for (const call of state.calls) {
    if (call.ended !== undefined) continue
    call.ended = ended
    call.phase = phase === "completed" ? "cancelled" : phase
    call.output = detail || "调用已取消。"
  }
  for (const step of state.steps) {
    if (step.phase === "running") step.phase = phase === "completed" ? "interrupted" : phase
  }
  state.events.push({ at: ended, kind: "end", text: detail })
}
