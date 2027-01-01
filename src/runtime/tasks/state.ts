import { imageLimits } from "@/lib/image-data"
import type { ArtifactRef } from "@/features/artifacts/types"
import type { Revision } from "@/features/artifacts/selection"
import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import type { ChatDelta, ChatRequest, ImageBudget, ImageOptions, Preset, Session, TaskMode } from "@/lib/types"
import type { Project } from "@/lib/projects"
import type { ThreadMessage } from "@assistant-ui/react"
import { ApiError } from "@/lib/types"
import { parseUrl } from "@/lib/compat"
import { credentialName, credentialUrl, redactCredentials } from "./redact"

export const limits = {
  ...imageLimits,
  mainRounds: 24, requests: 60, parallel: 3, agents: 8, childRounds: 8, callsPerRound: 8,
  idleMs: 120_000, taskMs: 30 * 60_000, artifactBytes: 2 * 1024 * 1024,
  outputBytes: 4 * 1024 * 1024, streamBytes: 32 * 1024 * 1024,
}

export type Phase = "waiting" | "running" | "input" | "paused" | "interrupted" | "completed" | "failed" | "cancelled"
export type Step = { id: string; title: string; phase: Phase; resultCallId?: string }
export type Invocation = {
  images?: Record<number, string>
  imageErrors?: Record<number, string>
  id: string; name: string; stepId?: string; started: number; ended?: number
  phase: Phase; output?: string; signature?: string; reusedFrom?: string
}
export type Agent = {
  id: string; callId: string; task: string; inputs: string[]; sourceIds: string[]
  phase: Phase; created: number; started?: number; ended?: number; answer: string
  sources: { url: string; title: string }[]; calls: Invocation[]; error?: string
}
export type TaskEvent = {
  at: number; kind: "start" | "request" | "plan" | "call" | "result" | "note" | "end" | "supplement" | "answer" | "question" | "lift" | "thought"
  callId?: string; stepId?: string; text?: string; scope?: string
}
export type TaskInput = {
  reviewDiff?: boolean
  /** 本轮采用的压缩结果和说明。 */
  compact?: import("../context").Compact; notice?: string
  /** 历史超过这个字符数时压缩较早的步骤。模型不支持压缩时不传。 */
  contextLimit?: number
  folder?: import("@/features/workspace-folder/folder").Folder
  preset?: Preset
  target?: ArtifactRef
  revision?: Revision
  persistent?: boolean
  recovery?: import("./recovery").Recovery
  mode: TaskMode; session: Session; threadId: string; messageId: string; request: ChatRequest
  messages: readonly ThreadMessage[]; project?: Project; temporary: boolean
}
export type TaskState = {
  folder?: boolean
  preset?: Preset
  imageBudget?: ImageBudget; imageOptions?: ImageOptions; imageTarget?: string; imageModel?: string; targetId?: string
  id: string; mode: TaskMode; account: string; keyId: string; threadId: string; messageId: string
  parentId: string; projectId?: string; files: string[]; model: string; effort?: string; protocol: "chat" | "responses"
  enabled: NonNullable<ChatRequest["enabledTools"]>; required: NonNullable<ChatRequest["requiredTools"]>
  started: number; ended?: number; phase: Phase; requests: number; outputBytes: number
  /** 最后一段正文开始的时间，用来显示思考了多久。 */
  answered?: number
  target?: ArtifactRef; artifacts?: ArtifactRef[]; restrictedFrom?: number; partial?: boolean
  temporary?: boolean; storageFailed?: boolean; readOnly?: boolean; resumedFrom?: string; scope?: string; uncertain?: string[]
  // limits 是 denied 中由补充内容识别出的部分，界面显示并可撤销。
  question?: import("./interaction").Decision; denied: string[]; limits?: string[]; inFlight: number; finalRound?: boolean
  steps: Step[]; calls: Invocation[]; events: TaskEvent[]; agents: Agent[]
}

// 只保留可公开的结果、思考摘要和绑定标识。密钥、协议回放、加密推理、原始参数和 AbortSignal 均留在执行栈。
export function initialState(input: TaskInput): TaskState {
  const { mode, request, project, messages, session, messageId, threadId } = input
  const started = Date.now()
  return {
    id: crypto.randomUUID(), mode, target: input.target, temporary: input.temporary, messageId, threadId, started,
    imageBudget: input.preset === "image" ? { images: 0, requests: 0, created: 0 } : undefined,
    targetId: request.editableImages?.find(ref => ref.id === request.imageTarget)?.imageId,
    imageModel: input.preset === "image" ? request.imageModel : undefined,
    imageOptions: request.imageOptions, imageTarget: request.imageTarget,
    preset: input.preset, partial: !!input.revision, folder: input.folder ? true : undefined,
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

export function clean(text: string, session: Session) {
  return redactCredentials(text, session.apiKey)
}

// 引用来自工具或上游的结构化字段，不经过正文脱敏。含凭据的链接直接舍弃，保留安全网址的正常查询参数。
export function publicSource(source: NonNullable<ChatDelta["source"]>, session: Session) {
  const url = parseUrl(source.url)
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return
  if ([...url.searchParams.keys()].some(name => credentialName.test(name))) return
  if (credentialUrl(source.url, session.apiKey)) return
  return { url: source.url, title: clean(source.title, session) }
}

export const childNotice = "子任务已中断。"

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

/** 每轮的思考存成一条事件，排在该轮的工具调用之前。partial 表示没有取完，已保存的更长时不替换。 */
export function saveThought(state: TaskState, text: string, partial = false) {
  const asked = state.events.findLastIndex(e => e.kind === "request")
  const saved = state.events.find((e, i) => i > asked && e.kind === "thought")
  if (!saved) state.events.splice(asked + 1, 0, { kind: "thought", at: state.events[asked]?.at ?? state.started, text })
  else if (!partial || text.length > (saved.text?.length ?? 0)) saved.text = text
}

/** 模型已给出完整答复时，是否还有没做完的部分。步骤由模型自己汇报，常常漏记最后一步，普通任务不据此判断。 */
export function unfinished({ calls, steps, preset, finalRound }: TaskState) {
  const failed = (...names: string[]) => calls.findLast(c => names.includes(c.name))?.phase === "failed"
  const research = preset === "research"
  return failed("write_file", "propose_change") || research && failed("update_plan") ||
    (research || !!finalRound) && steps.some(s => s.phase !== "completed")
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
