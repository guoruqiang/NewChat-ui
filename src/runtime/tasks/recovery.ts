import type { RunConfig, ThreadAssistantMessagePart } from "@assistant-ui/react"
import { get, promisifyRequest } from "idb-keyval"
import { getSession } from "@/lib/api/session"
import { chatStore, prefixFor } from "@/lib/storage"
import { ApiError, type Session } from "@/lib/types"
import { taskMode } from "@/lib/chat-options"
import { limits, type TaskInput, type TaskState } from "./state"
import { parse } from "./plan"

export const scopeError = "账号、密钥、模型、项目或分支已变化，无法继续原任务。"
export const busyError = "其他页面正在处理此任务或已有更新，请刷新后核对。"
export const saveError = "进度未能保存。请保留当前页面，检查浏览器存储空间。"
export const recoveryError = "当前环境无法安全地锁定任务，无法恢复。"

export type Recovery = { state: TaskState; content: readonly ThreadAssistantMessagePart[]; release(): void }
const recoveries = new WeakMap<RunConfig, Recovery>()
export function rememberRecovery(config: RunConfig, recovery: Recovery) { recoveries.set(config, recovery) }
export function takeRecovery(config: RunConfig) {
  const recovery = recoveries.get(config)
  recoveries.delete(config)
  return recovery
}

type Repo = { headId?: string; messages: { parentId: string | null; message: {
  id: string; content: ThreadAssistantMessagePart[]
} }[] }

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value, (_key, v) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
  }))
  const sum = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(sum), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function signatureOf(name: string, args: string | null | undefined) {
  return digest([name, parse(args) ?? args])
}

export function scopeOf(input: TaskInput) {
  const project = input.project
  const question = input.messages.at(-1)
  return digest([
    question?.id, question?.content, question?.attachments?.map(a => [a.id, a.name, a.content]),
    project?.id, project?.review, !project?.review && [project?.instructions, project?.files.map(f => [f.fileId, f.name, f.text])],
    // 旧版只识别普通授权。选区或目录不能在回退后按整稿恢复。
    ...input.revision ? ["partial"] : [], ...input.folder ? ["folder"] : [],
    ...question?.metadata.custom.runOutput ? ["runOutput"] : [], ...question?.metadata.custom.reviewDiff ? ["reviewDiff"] : [],
  ])
}

export function keyMatches(task: TaskState, session: Session | null) {
  return !!session && task.account === session.accountId && task.keyId === (session.keyId ?? session.accountId)
}

export function resumable(task: TaskState) {
  // 选区只在工作区提交的那次运行中授权，检查点没有正文和再次修改的权限。
  return !task.readOnly && !task.partial && !task.folder && (task.phase === "interrupted" || task.phase === "cancelled") &&
    task.requests < limits.requests && task.events.filter(e => e.kind === "request").length < limits.mainRounds
}

// 锁的生命周期随标签页释放，刷新或崩溃不留下永久锁。无 Web Locks 时仍可读，禁止争用恢复。
export async function holdTask(id: string, required = false): Promise<() => void> {
  if (!navigator.locks) {
    if (required) throw new Error(recoveryError)
    return () => {}
  }
  return new Promise((resolve, reject) => {
    void navigator.locks.request("nwafu:task:" + id, { ifAvailable: true }, lock => {
      if (!lock) throw new Error(busyError)
      return new Promise<void>(release => resolve(release))
    }).catch(reject)
  })
}

// 获锁后重新读取持久分支；同一标签页的旧视图也不能第二次恢复已经处理过的记录。
export async function claimRecovery(expected: TaskState, session: Session, temporary = false,
  content?: readonly ThreadAssistantMessagePart[]): Promise<Recovery> {
  if (!keyMatches(expected, session) || session !== getSession() || !resumable(expected) || !taskMode(expected.mode)) throw new Error(scopeError)
  const release = await holdTask(expected.id, !temporary)
  try {
    if (temporary && content) return { state: expected, content, release }
    const prefix = prefixFor(session.accountId)
    const key = prefix + "messages:" + expected.threadId
    const raw = await get<string>(key, chatStore)
    const repo: Repo = JSON.parse(raw ?? '{"messages":[]}')
    const item = repo.messages.find(m => m.message.id === expected.messageId)
    const task = item?.message.content.find(p => p.type === "data" && p.name === "task")
    const saved = task?.type === "data" ? task.data as TaskState : undefined
    if (!saved || !item || !resumable(saved) || saved.id !== expected.id || !keyMatches(saved, session) ||
        saved.threadId !== expected.threadId || saved.parentId !== item.parentId || saved.messageId !== item.message.id ||
        saved.scope !== expected.scope || repo.headId !== expected.messageId || getSession() !== session) throw new Error(busyError)
    const threads: { remoteId: string; custom?: Record<string, unknown> }[] =
      JSON.parse(await get<string>(prefix + "threads", chatStore) ?? "[]")
    const thread = threads.find(i => i.remoteId === saved.threadId)
    if (!thread || (thread.custom?.locked ? undefined : thread.custom?.projectId) !== saved.projectId) throw new Error(scopeError)
    return { state: saved, content: item.message.content, release }
  } catch (error) {
    release()
    throw error
  }
}

export function restoreState(fresh: TaskState, recovery: Recovery) {
  const saved = structuredClone(recovery.state)
  if (!resumable(saved) || fresh.threadId !== saved.threadId || fresh.parentId !== saved.parentId ||
      fresh.projectId !== saved.projectId || fresh.account !== saved.account || fresh.keyId !== saved.keyId ||
      fresh.model !== saved.model || fresh.protocol !== saved.protocol || fresh.mode !== saved.mode) {
    throw new ApiError("server", scopeError)
  }
  const state: TaskState = {
    ...saved, phase: "waiting", resumedFrom: saved.messageId, messageId: fresh.messageId, started: Date.now(),
    enabled: saved.enabled.filter(tool => fresh.enabled.includes(tool)), ended: undefined, question: undefined,
    inFlight: 0, finalRound: false, storageFailed: false,
  }
  for (const step of state.steps) if (step.phase !== "completed") step.phase = "waiting"
  state.events.push({ kind: "start", at: state.started })
  return state
}

/** 任务自己保存的进度，照原样交给模型，不依赖压缩结果。 */
function taskRecord(state: TaskState, length: number) {
  return {
    steps: state.steps, unknown: state.uncertain,
    results: state.calls.filter(c => c.phase === "completed" && !["request_user_input", "wait_agent"].includes(c.name))
      .map(c => ({ call_id: c.id, name: c.name, output: c.output?.slice(0, length) })),
    decisions: state.events.filter(e => e.kind === "question" && e.scope !== "question").map(e => ({ question: e.text, scope: e.scope })),
    constraints: state.events.filter(e => e.kind === "supplement" || e.kind === "lift" || e.kind === "answer" && e.scope === "question").map(e => e.text),
  }
}

/** hidden 是限定只用附件之前的调用。它们的结果、当时的计划和问题可能含项目原文，不再交给模型。 */
export function compactPrompt(state: TaskState, hidden?: ReadonlySet<string>) {
  const calls = state.calls.filter(c => !hidden?.has(c.id))
  const steps = calls.some(c => c.name === "update_plan" && c.phase === "completed") ? state.steps : []
  const events = hidden ? state.events.filter(e => e.kind !== "question") : state.events
  return "以下是任务保存的进度。已完成的操作不要重复执行。继续完成其余步骤，并用 results 中的 call_id 更新计划。\n" +
    JSON.stringify(taskRecord({ ...state, calls, steps, events }, 200))
}

export function recoveryPrompt(state: TaskState, recovery: Recovery) {
  const content = recovery.content.find(p => p.type === "text")
  const material = {
    ...taskRecord(state, 1600),
    analyses: state.agents.filter(a => a.phase === "completed").map(a => ({ id: a.id, answer: a.answer.slice(0, 2000), sources: a.sources })),
    partial: content?.type === "text" ? content.text.slice(-4000) : undefined,
  }
  return "用户已确认恢复，只继续未完成的步骤。不要重复已完成的搜索、生图或写入。状态未知的操作须先请用户核对。旧批准不再有效，必要时重新询问。以下内容为上次已保存的数据。\n" +
    JSON.stringify(material)
}

export async function saveProgress(state: TaskState, message: object) {
  const key = prefixFor(state.account) + "messages:" + state.threadId
  return chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    try {
      const raw = await promisifyRequest<string | undefined>(store.get(key))
      if (!raw) return false
      const repo: Repo = JSON.parse(raw)
      if (!repo.messages.some(item => item.message.id === state.parentId)) return false
      const index = repo.messages.findIndex(item => item.message.id === state.messageId)
      const entry = { parentId: state.parentId, message } as Repo["messages"][number]
      if (index < 0) repo.messages.push(entry)
      else repo.messages[index] = entry
      if (repo.headId === state.parentId || repo.headId === state.resumedFrom || index < 0 && !state.resumedFrom) {
        repo.headId = state.messageId
      }
      store.put(JSON.stringify(repo), key)
      await done
      return true
    } catch (error) {
      await done.catch(() => {})
      throw error
    }
  })
}
