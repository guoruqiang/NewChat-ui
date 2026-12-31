import { fileKind } from "@/features/artifacts/types"
import { sourceLink } from "@/lib/api/search"
import { taskCallPart } from "@/runtime/tasks/agent-tools"
import { record as isRecord, type Values } from "@/runtime/tasks/plan"
import type { Agent, Invocation, Phase, Step, TaskEvent, TaskState } from "@/runtime/tasks/state"

// 只重建用于阅读的字段。外部记录不控制账号、会话、文件范围、执行参数和授权。
function text(value: unknown) {
  if (typeof value !== "string") throw new Error("对话备份格式不正确。")
  return value
}

function records(value: unknown): Values[] {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error("对话备份格式不正确。")
  return value
}

function optional(value: unknown) { return value === undefined ? undefined : text(value) }

function time(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(new Date(value).getTime())) throw new Error("对话备份格式不正确。")
  return value
}

function phase(value: unknown): Phase {
  if (value === "completed" || value === "failed" || value === "cancelled") return value
  return "interrupted"
}

function calls(value: unknown): Invocation[] {
  return records(value).map(c => ({
    id: text(c.id), name: text(c.name), stepId: optional(c.stepId), phase: phase(c.phase),
    started: time(c.started), ended: time(c.ended ?? c.started), output: optional(c.output) ?? "调用结果待核对。",
  }))
}

function agents(value: unknown): Agent[] {
  return records(value).map(a => ({
    id: text(a.id), callId: text(a.callId), task: text(a.task), phase: phase(a.phase), answer: text(a.answer),
    error: optional(a.error), inputs: Array.isArray(a.inputs) ? a.inputs.map(text) : [], sourceIds: [],
    created: time(a.created), ended: time(a.ended ?? a.created), calls: calls(a.calls),
    sources: records(a.sources).flatMap(s => {
      const link = sourceLink(s.url, s.title)
      return link ? [link] : []
    }),
  }))
}

export function readTask(value: unknown) {
  if (!isRecord(value)) throw new Error("对话备份格式不正确。")
  const actions = calls(value.calls)
  const steps: Step[] = records(value.steps).map(s => {
    const result = actions.find(a => a.id === s.resultCallId && a.phase === "completed")
    return {
      id: text(s.id), title: text(s.title), resultCallId: result?.id,
      phase: s.phase === "completed" && !result ? "interrupted" : phase(s.phase),
    }
  })
  const events: TaskEvent[] = records(value.events).flatMap(e => {
    const kind = e.kind
    if (kind !== "note" && kind !== "call" && kind !== "question" && kind !== "answer" && kind !== "supplement" && kind !== "thought") return []
    return [{ kind, at: time(e.at), text: optional(e.text), callId: optional(e.callId) }]
  })
  const task: TaskState = {
    id: crypto.randomUUID(), readOnly: true, account: "", keyId: "", threadId: "", parentId: "", messageId: "",
    preset: value.mode === "work" && (value.preset === "research" || value.preset === "image") ? value.preset : undefined,
    mode: value.mode === "code" ? "code" : "work", model: text(value.model), protocol: value.protocol === "chat" ? "chat" : "responses",
    started: time(value.started), ended: time(value.ended ?? value.started), phase: phase(value.phase),
    answered: value.answered === undefined ? undefined : time(value.answered),
    artifacts: value.artifacts === undefined ? undefined : records(value.artifacts).map(ref => ({
      id: text(ref.id), version: time(ref.version), name: text(ref.name), kind: fileKind(text(ref.name)),
    })),
    steps, calls: actions, events, agents: agents(value.agents), enabled: [], required: [], files: [],
    inFlight: 0, requests: 0, outputBytes: 0, denied: [],
  }
  // 重新生成嵌套消息，忽略文件中可能携带的任意工具参数、审批、外链和模型元数据。
  return [{ type: "data" as const, name: "task", data: task }, ...actions.map(c => taskCallPart(c, task.agents))]
}
