import { promisifyRequest } from "idb-keyval"
import { addUsage, recordUsage, usageChanges } from "@/features/usage/store"
import type { SavedReply } from "@/runtime/reply-content"
import { dropJob, requestJob } from "./api/backend"
import { compactionHeaders } from "./api/compaction"
import { responseError } from "./api/errors"
import { getSession } from "./api/session"
import { anySignal } from "./compat"
import { chatStore, historyErrors, onHistoryRemoval, prefixFor, settledReplies } from "./storage"
import type { ChatDelta, ChatRequest, Session } from "./types"

// 一轮对话提交前写入本机的待取记录。页面关闭后凭编号取回，回答写进历史后删除。
export type ReplyJob = {
  id: string; created: number; threadId: string; parentId: string; messageId: string
  /** 工作模式的子任务编号。主任务和普通聊天没有。 */
  agentId?: string
  /** 工作模式。内容以检查点为准，不带 before。 */
  task?: boolean
  keyId: string; model: string; protocol: "chat" | "responses"
  /** 本轮声明了渠道自带的搜索，回放时照样识别搜索记录。 */
  search?: boolean
  custom?: Record<string, unknown>
  /** 这一轮之前已累计的内容。只用于普通聊天。 */
  before?: SavedReply
  /** 已读完并计过用量，只差写进历史。 */
  settled?: boolean
}
type Tokens = ChatDelta["usage"]
type Round = { job: ReplyJob; saved: boolean; outcome: "open" | "settled" | "refused" | "unreachable" | "gone" }

export const ownerOf = (session: Session) => session.keyId ?? session.accountId
export const replyPrefix = (account: string, thread?: string) => prefixFor(account) + "reply-job:" + (thread ? thread + ":" : "")
type Address = Pick<ReplyJob, "threadId" | "messageId" | "agentId">
export const replyKey = (account: string, job: Address) => replyPrefix(account, job.threadId) + job.messageId + ":" + (job.agentId ?? "main")
export const replyLock = (job: Pick<ReplyJob, "messageId" | "agentId">) => "nwafu:reply:" + job.messageId + ":" + (job.agentId ?? "main")
const failed = () => historyErrors.dispatchEvent(new Event("error"))
/** 本页正在生成的回答，取回时跳过。 */
export const liveReplies = new Set<string>()

export function listReplies(account: string, thread?: string) {
  const start = replyPrefix(account, thread)
  return chatStore("readonly", store =>
    promisifyRequest<ReplyJob[]>(store.getAll(IDBKeyRange.bound(start, start + "\uffff"))))
}

/** 在一个事务里核对编号后修改。记录已被删除或换成下一轮时返回 false。 */
export async function changeReply(session: Session, job: ReplyJob, change: (store: IDBObjectStore, current: ReplyJob, key: string) => unknown) {
  const key = replyKey(session.accountId, job)
  return chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    try {
      const current = await promisifyRequest<ReplyJob | undefined>(store.get(key))
      if (current?.id !== job.id) return false
      await change(store, current, key)
      await done
      return true
    } catch (error) {
      try { store.transaction.abort() } catch { /* 异步错误可能已中止事务 */ }
      await done.catch(() => {})
      throw error
    }
  })
}

/** 这一轮已读完，用量和标记一起写入，重复调用不会多计。 */
export async function settleReply(session: Session, job: ReplyJob, usage?: Tokens) {
  const saved = await changeReply(session, job, async (store, current, key) => {
    if (current.settled) return
    await addUsage(store, session, job.model, job.threadId, usage)
    store.put({ ...current, settled: true }, key)
  })
  if (saved) usageChanges.dispatchEvent(new Event(session.accountId))
}

/** 不再需要这一轮。通知后端删除，仍在生成时一并停止。 */
export async function forgetReply(session: Session, job: ReplyJob, count = false) {
  void dropJob(job.id, session.apiKey)
  const saved = await changeReply(session, job, async (store, current, key) => {
    if (count && !current.settled) await addUsage(store, session, job.model, job.threadId)
    store.delete(key)
  })
  if (saved && count) usageChanges.dispatchEvent(new Event(session.accountId))
}

/** 删除会话或清空记录时调用。 */
export async function removeReplies(account: string, thread?: string) {
  const list = await listReplies(account, thread)
  if (!list.length) return
  await chatStore("readwrite", store => {
    for (const job of list) store.delete(replyKey(account, job))
    return promisifyRequest(store.transaction)
  })
  const session = getSession()
  if (session?.accountId !== account) return
  for (const job of list) if (job.keyId === ownerOf(session)) void dropJob(job.id, session.apiKey)
}

// 同一条回答在生成期间一直占用，其他标签页不会重复取。没有 Web Locks 时照常生成，但不留待取记录。
async function hold(job: ReplyJob) {
  if (!navigator.locks) return
  return new Promise<(() => void) | undefined>(resolve => {
    void navigator.locks.request(replyLock(job), { ifAvailable: true }, lock => {
      if (!lock) return resolve(undefined)
      return new Promise<void>(release => resolve(release))
    }).catch(() => resolve(undefined))
  })
}

/** 跟踪一次 streamChat 的各轮请求。每轮换新编号，同一条回答只留最近一轮的记录。 */
export function trackReply(session: Session, options: ChatRequest) {
  const { signal, task } = options
  const reply = options.reply!
  const threadId = options.threadId!
  // 会话被删除时停止读取。
  const removed = new AbortController()
  const ended = new AbortController()
  const active = anySignal([signal, removed.signal, ended.signal])
  const off = onHistoryRemoval(session.accountId, threadId, () => removed.abort())
  let release: (() => void) | undefined
  let round: Round | undefined
  const live = replyLock(reply)
  liveReplies.add(live)

  async function send(path: string, body: object): Promise<Response> {
    const last = round
    const before = await reply.prepare?.()
    active.throwIfAborted()
    const kind = path === "/v1/responses" ? "responses" : "chat"
    const { messageId, parentId, agentId, custom } = reply
    const job: ReplyJob = {
      id: crypto.randomUUID(), created: Date.now(), threadId, parentId, messageId, agentId, task: task ? true : undefined,
      keyId: ownerOf(session), model: options.model, protocol: kind, custom, before: before ?? undefined,
      search: "tools" in body && Array.isArray(body.tools) && body.tools.some(tool => tool?.type === "web_search") || undefined,
    }
    release ??= await hold(job)
    const current: Round = round = { job, saved: false, outcome: "open" }
    if (release) {
      try {
        await chatStore("readwrite", store => {
          store.put(job, replyKey(session.accountId, job))
          return promisifyRequest(store.transaction)
        })
        current.saved = true
      } catch { failed() }
    }
    // 上一轮已读完，内容和工具结果都已存进本机。
    if (last) void dropJob(last.job.id, session.apiKey)
    active.throwIfAborted()
    // 由后端判断上游有没有中断。手机切到后台后计时器会停，回来时不能误判为超时。
    task?.hold?.()
    let received = false
    try {
      const response = await requestJob({ id: job.id, kind, apiKey: session.apiKey, signal: active, headers: compactionHeaders(body), body: JSON.stringify(body), patient: !!last }, {
        accepted: reply.accepted,
        failed: gone => { current.outcome = gone ? "gone" : "unreachable" },
      })
      received = true
      if (response.ok) return response
      const error = await responseError(response)
      await settle()
      throw error
    } catch (error) {
      if (!received && !active.aborted && current.outcome === "open") current.outcome = "refused"
      throw error
    }
  }

  /** 一轮读完时调用。停止、换号和断线也会走到这里，都留给 close 处理。 */
  async function settle(usage?: Tokens) {
    const current = round
    if (current?.outcome !== "open" || active.aborted || getSession() !== session) return
    current.outcome = "settled"
    if (!current.saved) return recordUsage(session, options.model, threadId, usage)
    try { await settleReply(session, current.job, usage) } catch { failed() }
  }

  async function close(usage?: Tokens) {
    off()
    const current = round
    try {
      if (!current || current.outcome === "settled" || removed.signal.aborted) return
      const { job, saved, outcome } = current
      const stopped = signal.aborted && !signal.reason?.detach
      // 换号、离开页面或一直连不上时保留记录，以后再取。
      if (getSession() !== session || !stopped && (signal.aborted || outcome === "unreachable")) return
      if (outcome === "open" && !stopped) return await settle(usage)
      const count = outcome !== "refused"
      if (saved) return await forgetReply(session, job, count)
      void dropJob(job.id, session.apiKey)
      if (count) await recordUsage(session, options.model, threadId)
    } catch { failed() } finally {
      // 停止还没读完的连接。
      ended.abort()
      liveReplies.delete(live)
      release?.()
      if (current?.saved && current.outcome === "settled") remember(session, current.job)
    }
  }
  return { send, settle, close, get removed() { return removed.signal.aborted } }
}

// 最终内容写进历史后才删除记录和后端的副本，由 storage 在写入会话时调用。
function remember(session: Session, job: ReplyJob) {
  const list = settledReplies.get(job.messageId) ?? []
  list.push(() => forgetReply(session, job))
  settledReplies.set(job.messageId, list)
}
