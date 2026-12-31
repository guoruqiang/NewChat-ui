import type { ThreadAssistantMessage, ThreadAssistantMessagePart } from "@assistant-ui/react"
import { promisifyRequest } from "idb-keyval"
import { asMessageError } from "@/app/chat-errors"
import { addUsage, usageChanges } from "@/features/usage/store"
import type { ReplyContent } from "@/runtime/reply-content"
import { lasting } from "@/runtime/reply-draft"
import { interruptedContent } from "@/runtime/tasks/checkpoint"
import { checkResult } from "@/runtime/tasks/finish"
import { childNotice, clean, finishState, publicError, publicSource, saveThought, type TaskState } from "@/runtime/tasks/state"
import { imageTools } from "./image-data"
import { isDraft, mergeMessage } from "./merge-history"
import { listReplies, replyKey, replyPrefix, type ReplyJob } from "./reply-jobs"
import { readMessages } from "./storage"
import { ApiError, type ChatDelta, type Session } from "./types"

/** 一轮取回并回放后的结果。 */
export type Outcome = {
  content: ReplyContent
  /** 本轮收到的正文和来源，工作模式据此更新检查点。 */
  text: string; sources: NonNullable<ChatDelta["source"]>[]
  usage?: ChatDelta["usage"]
  /** 模型要求调用的工具。取回时不执行。 */
  tools?: string[]
  error?: unknown
  stopped?: boolean
}
type Result = "completed" | "failed" | "interrupted" | "stopped"

export const unfinished = "关闭网页时工具还没执行完，回答没有做完。请重试。"
const statusOf = (error: unknown) => ({ type: "incomplete", reason: "error", error: asMessageError(error) }) as const
export const partOf = (message: ThreadAssistantMessage | undefined) => {
  const part = message?.content.find(p => p.type === "data" && p.name === "task")
  return part?.type === "data" ? part.data as TaskState : undefined
}
/** 本机保存的这条回答，包括生成中的存档。 */
export async function savedMessage(account: string, { threadId, messageId }: { threadId: string; messageId: string }) {
  const [raw] = await readMessages(account, [threadId])
  const messages: { message: ThreadAssistantMessage }[] = raw ? JSON.parse(raw).messages : []
  return messages.find(item => item.message.id === messageId)?.message
}
const textOf = (parts: readonly ThreadAssistantMessagePart[]) => parts.map(part => part.type === "text" ? part.text : "").join("")
const jobId = (part: ThreadAssistantMessagePart) => part.type === "image" ? part.providerMetadata?.newchat?.job : undefined

/** 核对记录没有换成别的一轮，然后计入用量并删除。与写入历史在同一个事务里，重复取回不会多计。 */
async function take(store: IDBObjectStore, session: Session, job: ReplyJob, usage: ChatDelta["usage"]) {
  const key = replyKey(session.accountId, job)
  const record = await promisifyRequest<ReplyJob | undefined>(store.get(key))
  if (record?.id !== job.id) return
  if (!record.settled) await addUsage(store, session, job.model, job.threadId, usage)
  store.delete(key)
  return record
}

async function mergeChat(session: Session, job: ReplyJob, outcome: Outcome) {
  const { accountId } = session
  // 只差生图工具的结果时，图片会另行取回，不算没做完。
  const drawing = !!outcome.tools?.length && outcome.tools.every(name => imageTools.includes(name))
  const failure = outcome.error ?? (outcome.tools && !drawing ? new ApiError("server", unfinished) : undefined)
  let result: Result = failure ? "failed" : outcome.stopped ? "stopped" : "completed"
  const saved = await mergeMessage(accountId, job, async (message, { store }) => {
    const record = await take(store, session, job, outcome.usage)
    if (!record) return false
    // 在线时已经写入最终结果，只差清理。
    if (message && !isDraft(message) && (message.status.type === "complete" || record.settled)) {
      result = message.status.type === "complete" ? "completed" : "failed"
      return
    }
    const replayed = lasting(outcome.content.parts)
    // 没取完时，本机存档里可能有更多之前收到的内容。
    const more = (outcome.error || outcome.stopped) && message &&
      (!outcome.text || textOf(message.content).length > textOf(replayed).length)
    const content = [...more ? message.content : replayed]
    const present = new Set(content.map(jobId))
    const notes = new Set(content.flatMap(part => part.type === "data" && part.name === "activity" ? [part.data] : []))
    // 另行取回的图片和它们失败的原因可能先写入。
    for (const part of message?.content ?? []) {
      if (part.type === "data" && part.name === "activity" ? !notes.has(part.data) : jobId(part) && !present.has(jobId(part))) content.push(part)
    }
    if (!content.length && !failure && !outcome.stopped) return
    const { replyDraft: _, ...custom } = message?.metadata.custom ?? {}
    return {
      ...message, id: job.messageId, role: "assistant", createdAt: message?.createdAt ?? new Date(job.created), content,
      metadata: { ...message?.metadata, custom: { ...job.custom, ...custom } },
      status: failure ? statusOf(failure) : outcome.stopped ? { type: "incomplete", reason: "cancelled" } : { type: "complete", reason: "stop" },
    } as ThreadAssistantMessage
  })
  return saved ? result : undefined
}

// 没有副作用、恢复时重做也不花钱的调用，不必让用户核对。
const harmless = new Set(["wait_agent", "update_plan", "calculate", "count_text", "list_files", "read_file"])

function mergeSources(list: { url: string; title: string }[], outcome: Outcome, session: Session) {
  const known = new Set(list.map(source => source.url))
  for (const source of outcome.sources) {
    const link = publicSource(source, session)
    if (link && !known.has(link.url)) { known.add(link.url); list.push(link) }
  }
}

/** 主任务给出最终答复，且没有更晚的子任务结果或用户补充需要它再看一遍。 */
function concluded(state: TaskState) {
  const asked = state.events.findLast(e => e.kind === "request")?.at ?? 0
  return state.agents.every(a => a.ended && a.phase !== "interrupted" && a.ended <= asked) &&
    !state.question && !state.events.some(e => (e.kind === "supplement" || e.kind === "lift") && e.at > asked)
}

/** 根据检查点和本轮结果算出新的消息，不修改传入的内容。 */
async function nextTask(session: Session, job: ReplyJob, outcome: Outcome, message: ThreadAssistantMessage, last: boolean) {
  const saved = partOf(message)!
  // 退出登录时运行时写下的是最后一次界面内容，状态还停在运行中。此时没有页面在运行它，先按中断整理。
  const content: ThreadAssistantMessagePart[] = saved.ended ? structuredClone([...message.content]) : interruptedContent(message.content, saved)
  const state = partOf({ ...message, content })!
  let status = message.status
  if (job.agentId) {
    const agent = state.agents.find(a => a.id === job.agentId)
    if (agent && agent.phase === "interrupted") {
      mergeSources(agent.sources, outcome, session)
      if (outcome.text.trim()) agent.answer = clean(outcome.text, session)
      if (outcome.error) agent.error = publicError(outcome.error, session)
      else if (!outcome.tools && !outcome.stopped && agent.answer.trim()) {
        agent.phase = "completed"
        agent.ended = Date.now()
        agent.error = undefined
      }
    }
  } else {
    const thought = clean(outcome.content.reasoning, session).trim()
    if (thought) saveThought(state, thought, !!outcome.error || !!outcome.stopped)
    if (outcome.text.trim()) {
      const text = { type: "text" as const, text: clean(outcome.text, session) }
      const index = content.findIndex(p => p.type === "text")
      // 没取完时，检查点里可能有更多已收到的正文。
      const more = (outcome.error || outcome.stopped) && textOf(content).startsWith(text.text)
      if (index < 0) content.push(text)
      else if (!more) content[index] = text
    }
    const sources = content.flatMap(p => p.type === "source" && p.sourceType === "url" ? [{ url: p.url, title: p.title ?? "" }] : [])
    const known = sources.length
    mergeSources(sources, outcome, session)
    for (const link of sources.slice(known)) content.push({ type: "source", sourceType: "url", id: link.url, ...link })
    // 渠道自己画的图只在这一轮的回答里，检查点可能已经存过同一张。
    const images = new Set(content.map(p => p.type === "image" ? p.image : undefined))
    for (const part of outcome.content.parts) if (part.type === "image" && !images.has(part.image)) content.push(part)
    status = outcome.error ? statusOf(outcome.error) : { type: "incomplete", reason: outcome.stopped ? "cancelled" : "other" }
    if (outcome.stopped) state.phase = "cancelled"
    if (!outcome.error && !outcome.tools && !outcome.stopped && concluded(state) &&
        await checkResult(state, outcome.text, content).catch(() => "failed") === "completed") {
      if (state.events.at(-1)?.kind === "end") state.events.pop()
      state.uncertain = undefined
      finishState(state, "completed")
      status = { type: "complete", reason: "stop" }
    }
  }
  // 模型请求已有结果，不再需要用户核对。有一条取不回时仍然保留。
  const lost = status.type === "incomplete" && status.reason === "error" ||
    state.agents.some(a => a.phase === "interrupted" && a.error && a.error !== childNotice)
  state.uncertain = state.uncertain?.filter(name => !harmless.has(name) && (name !== "model" || !last || lost || !!outcome.stopped))
  return { ...message, content, status } as ThreadAssistantMessage
}

async function mergeTask(session: Session, job: ReplyJob, outcome: Outcome) {
  const { accountId } = session
  // 完成条件要另读成果，不能放在同一个事务里。先算好，写入时核对检查点没有变化，变了就重算。
  for (let i = 0; i < 5; i++) {
    const before = await savedMessage(accountId, job)
    const state = partOf(before)
    const editable = before && state && (!state.ended || state.phase === "interrupted") && !state.readOnly &&
      state.threadId === job.threadId && state.messageId === job.messageId
    const others = (await listReplies(accountId, job.threadId)).filter(item => item.messageId === job.messageId && item.id !== job.id)
    const next = editable ? await nextTask(session, job, outcome, before, !others.length) : undefined
    let changed = false
    const saved = await mergeMessage(accountId, job, async (message, { store }) => {
      const start = replyPrefix(accountId, job.threadId) + job.messageId + ":"
      const left = await promisifyRequest<ReplyJob[]>(store.getAll(IDBKeyRange.bound(start, start + "\uffff")))
      if (JSON.stringify(message) !== JSON.stringify(before) || left.filter(item => item.id !== job.id).length !== others.length) {
        changed = true
        return false
      }
      return await take(store, session, job, outcome.usage) ? next : false
    })
    if (changed) continue
    if (!saved) return
    const final = partOf(next) ?? state
    const result: Result = final?.phase === "completed" ? "completed" : next?.status.type === "incomplete" && next.status.reason === "error" ? "failed" : "interrupted"
    return result
  }
  throw new Error("检查点一直在变化")
}

/** 把取回的一轮写进历史，同时计入用量并删除待取记录。记录已不在时返回空。 */
export async function mergeReply(session: Session, job: ReplyJob, outcome: Outcome) {
  // 检查点没能写入时退回普通回答，至少保留正文。子任务的结论没有地方可放，只能放弃。
  const task = job.task && (job.agentId || partOf(await savedMessage(session.accountId, job)))
  const result = task ? await mergeTask(session, job, outcome) : await mergeChat(session, job, outcome)
  if (result) usageChanges.dispatchEvent(new Event(session.accountId))
  return result
}
