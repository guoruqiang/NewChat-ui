import type { ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { get } from "idb-keyval"
import { report } from "@/features/attention/store"
import { expireSession } from "@/features/auth/auth-store"
import { ReplyContent } from "@/runtime/reply-content"
import { offerContinue, offeredAt } from "@/runtime/tasks/active"
import { limits } from "@/runtime/tasks/state"
import { collectJob, dropJob } from "./api/backend"
import { LostReply } from "./api/errors"
import { getSession } from "./api/session"
import type { Post, TaskDriver } from "./api/tools"
import { anySignal } from "./compat"
import { lockName, listImages, recoverImage, type ImageJob } from "./image-jobs"
import { announceMerge, recoveryEvents, showReply, viewers, type Collected } from "./image-progress"
import { loadPart } from "./lazy"
import { mergeReply, partOf, savedMessage, type Outcome } from "./reply-history"
import { forgetReply, listReplies, liveReplies, ownerOf, replyKey, replyLock, type ReplyJob } from "./reply-jobs"
import { chatStore, historyErrors, onHistoryRemoval, prefixFor, settledReplies, unsaved } from "./storage"
import { ApiError, type ChatDelta, type ChatRequest, type Session } from "./types"

// 关闭网页或断线后，由账号层统一取回还没存进本机的文字和图片，没打开的会话也一样。
type Item = { lock: string; image?: ImageJob; reply?: ReplyJob; job: ImageJob | ReplyJob; ready: boolean }
type Thread = { remoteId: string; status?: string; custom?: { locked?: boolean } }

export const lostReply = "无法取回完整回答。已保留收到的内容，渠道可能已计费。"
// 一次生成最多 30 分钟，结束后后端保留 1 小时。更早的已经取不到，不再为它切换会话。
export const collectable = 90 * 60_000
/** 同时最多取回两条，当前会话不受限制。显示进度的间隔也放在这里，测试时调小。 */
export const pace = { background: 2, publish: 500, settle: 1500 }

async function listItems(session: Session): Promise<Item[]> {
  const [images, replies] = await Promise.all([listImages(session.accountId), listReplies(session.accountId)])
  return [
    ...images.map(job => ({ lock: lockName(job.id), image: job, job, ready: !!job.image || !!job.activity })),
    ...replies.map(job => ({ lock: replyLock(job), reply: job, job, ready: !!job.settled })),
  ].filter(item => item.job.keyId === ownerOf(session)).sort((a, b) => b.job.created - a.job.created)
}

/** 仍有内容待取的会话，最近的在前。其他标签页正在生成或取回的不算。 */
export async function pendingThreads(session: Session) {
  const list = await listItems(session)
  if (!list.length) return []
  const { held } = await navigator.locks.query()
  const busy = new Set(held?.map(lock => lock.name))
  return [...new Set(list.filter(item => Date.now() - item.job.created < collectable && !busy.has(item.lock)).map(item => item.job.threadId))]
}

/** 这个会话还有没合并的回答，或刚取回、马上要接着做的任务。用户十分钟内没有打开会话的，不再等。 */
export async function unfinishedIn(session: Session, threadId: string, last?: ThreadMessage) {
  const task = last?.role === "assistant" ? partOf(last) : undefined
  if (task && Date.now() - offeredAt(task.id) < 10 * 60_000) return true
  return (await listItems(session)).some(({ job }) => job.threadId === threadId && Date.now() - job.created < collectable)
}

class NeedsTools extends Error {
  readonly names: string[]
  constructor(names: string[]) { super("tools"); this.names = names }
}

type Parser = (options: ChatRequest, post: Post) => AsyncGenerator<ChatDelta>
const parserOf = (protocol: ReplyJob["protocol"]) => loadPart(async (): Promise<Parser> => {
  if (protocol !== "chat") return (await import("./api/responses")).streamResponses
  const { streamChatCompletions } = await import("./api/chat-completions")
  return (options, post) => streamChatCompletions(options, post, post)
})
const pictured = (parts?: readonly ThreadAssistantMessagePart[]) => !!parts?.some(part => part.type === "image")

/** 用原来的协议解析器读取回的响应。遇到工具调用就停下，不执行，也不会再发请求。 */
function replay(parse: Parser, job: ReplyJob, response: Response, signal: AbortSignal, drawn: boolean): AsyncGenerator<ChatDelta> {
  const driver: TaskDriver = {
    rounds: 2, final: false, lenient: !job.task, drawn,
    before: async () => job.search ? { tools: [{ type: "web_search" }] } : {},
    execute: async calls => { throw new NeedsTools(calls.map(call => call.name ?? "")) },
    review: async () => false, hostedSearch: () => false,
    received() {}, clearIdleTimer() {},
  }
  let read = false
  const post = async () => {
    if (read) throw new NeedsTools([])
    read = true
    return response
  }
  const options: ChatRequest = { model: job.model, protocol: job.protocol, messages: [], signal, enabledTools: [], requiredTools: [], task: driver }
  return parse(options, post)
}

const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  const stop = () => reject(signal.reason)
  if (signal.aborted) stop()
  else signal.addEventListener("abort", stop, { once: true })
})

/** 取回一轮对话并合入历史。调用前须持有这条回答的锁。返回是否已处理完。 */
async function recoverReply(session: Session, listed: ReplyJob, signal: AbortSignal, background: boolean) {
  const { accountId, apiKey } = session
  const job = await get<ReplyJob>(replyKey(accountId, listed), chatStore)
  if (!job) return true
  const { threadId, messageId } = job
  const stop = new AbortController()
  const removed = new AbortController()
  const active = anySignal([signal, stop.signal, removed.signal])
  const off = onHistoryRemoval(accountId, threadId, () => removed.abort())
  const content = new ReplyContent(apiKey, job.before)
  const outcome: Outcome = { content, text: "", sources: [] }
  const shown: Collected = { threadId, parentId: job.parentId, messageId, created: job.created, stop: () => stop.abort() }
  const publish = () => showReply(job.id, job.task ? { ...shown, text: job.agentId ? undefined : outcome.text } : { ...shown, parts: content.parts })
  const hide = showReply(job.id, job.before ? { ...shown, parts: content.parts } : shown)
  let published = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let unreachable = false
  try {
    try {
      // 解析器是单独的文件。没下载到时不动后端的内容，以后再取。
      unreachable = true
      const parse = await Promise.race([parserOf(job.protocol), aborted(active)])
      unreachable = false
      // 图片在之前几轮画好时，最后一轮可以没有文字。
      const drawn = pictured(job.before?.extra) || !!job.task && !job.agentId && pictured((await savedMessage(accountId, job))?.content)
      const response = await collectJob(job.id, apiKey, active, { sure: true, background, failed: gone => { unreachable = !gone } })
      if (!response) throw new LostReply(lostReply)
      for await (const delta of replay(parse, job, response, active, drawn)) {
        if (delta.usage) outcome.usage = delta.usage
        if (delta.source) outcome.sources.push(delta.source)
        outcome.text += delta.text ?? ""
        content.add(delta)
        timer ??= setTimeout(() => {
          timer = undefined
          published = Date.now()
          publish()
        }, Math.max(0, published + pace.publish - Date.now()))
      }
    } catch (error) {
      if (error instanceof NeedsTools) outcome.tools = error.names
      else outcome.error = error
    }
    if (removed.signal.aborted) return true
    if (stop.signal.aborted) {
      outcome.stopped = true
      outcome.error = undefined
      // 会话还没写进历史时也要停下，后端的任务一并取消。
      void dropJob(job.id, apiKey)
    } else if (active.aborted || unreachable || session !== getSession()) return false
    clearTimeout(timer)
    const result = await mergeReply(session, job, outcome)
    if (!result) {
      // 提问没有写进历史，以后也接不上。过期后删除记录。
      if (outcome.stopped || Date.now() - job.created > collectable) await forgetReply(session, job, true)
      return !await get(replyKey(accountId, job), chatStore)
    }
    if (!outcome.stopped) void dropJob(job.id, apiKey)
    // 结果已写进历史，此时才让登录失效，重新登录后不会再取到同一个 401。
    if (outcome.error instanceof ApiError && outcome.error.status === 401) expireSession(session, undefined, outcome.error)
    return true
  } finally {
    clearTimeout(timer)
    hide()
    off()
  }
}

/** 一条回答的内容都取完后，按现有规则提醒一次。 */
async function remind(session: Session, { threadId, messageId }: ImageJob | ReplyJob) {
  const { accountId } = session
  if (session !== getSession()) return
  const left = (await listItems(session)).filter(item => item.job.threadId === threadId)
  if (left.length) return
  const message = await savedMessage(accountId, { threadId, messageId })
  if (!message || session !== getSession()) return report(accountId, threadId)
  const { status } = message
  const state = partOf(message)
  const waiting = state?.phase === "interrupted"
  // 没有取回失败，没有等用户回答的问题，也没到时限，回到会话时直接接着做。
  if (waiting && !state.uncertain?.length && (state.ended ?? 0) - state.started < limits.taskMs && !(status.type === "incomplete" && status.reason === "error") &&
      !state.calls.some(c => c.name === "request_user_input" && c.phase === "interrupted")) offerContinue(state.id)
  report(accountId, threadId, status.type === "incomplete" && status.reason === "cancelled" ? undefined
    : status.type === "incomplete" && status.reason === "error" ? "failed" : waiting ? "input" : "done", messageId)
}

/** 登录后调用一次。返回停止函数。onPending 在开始取回前得到仍有内容待取的会话。 */
export function startRecovery(session: Session, onPending?: (threads: string[]) => void) {
  const controller = new AbortController()
  const { signal } = controller
  const current = () => !signal.aborted && session === getSession()
  const running = new Map<string, boolean>()
  const waiting = new Set<string>()
  // 本轮没能处理完的，等恢复网络、回到前台等外部变化后再试，不原地重复。
  let skipped = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const failed = () => { if (current()) historyErrors.dispatchEvent(new Event("error")) }
  const schedule = (delay = 0) => {
    clearTimeout(timer)
    timer = setTimeout(() => void scan().catch(failed), delay)
  }

  async function process(item: Item, main: boolean) {
    const { lock, job } = item
    running.set(lock, main)
    let held = false
    let done = false
    try {
      await navigator.locks.request(lock, { ifAvailable: true }, async available => {
        if (!available || !current()) return
        held = true
        const { threadId, parentId, messageId } = job
        const work = () => item.image ? recoverImage(session, item.image, signal, !main) : recoverReply(session, item.reply!, signal, !main)
        let told = false
        report(session.accountId, threadId, "running")
        try {
          done = await (item.reply?.task ? guarded(session, item.reply, work) : work())
          if (done) await remind(session, job)
          told = done
        } finally {
          // 写不进本机时也要让会话离开生成中的状态。
          if (!told) report(session.accountId, threadId)
          announceMerge({ threadId, parentId, messageId })
        }
      })
    } catch { if (current()) unsaved() } finally { running.delete(lock) }
    if (!current()) return
    if (held && !done) skipped.add(lock)
    if (held) schedule()
    else void follow(item)
  }

  /** 另一个标签页正在处理。等它结束后更新本页，没做完就接手。 */
  async function follow({ lock, job, reply }: Item) {
    if (waiting.has(lock)) return
    waiting.add(lock)
    const { threadId, parentId, messageId, created } = job
    // 对方可能已进入下一轮，停止时按当前的记录处理。
    const stop = async () => {
      const current = await get<ReplyJob>(replyKey(session.accountId, reply!), chatStore)
      if (current) await forgetReply(session, current, true)
    }
    const hide = reply && showReply(reply.id, { threadId, parentId, messageId, created, stop: () => { void stop().catch(failed) } })
    try {
      await navigator.locks.request(lock, { signal }, () => {})
      // 对方释放锁后还要一点时间写进历史。
      await new Promise(done => setTimeout(done, pace.settle))
    } catch { return } finally {
      waiting.delete(lock)
      hide?.()
    }
    if (!current()) return
    announceMerge({ threadId, parentId, messageId })
    schedule()
  }

  async function scan() {
    if (!current()) return
    const list = await listItems(session)
    if (!list.length || !current()) return
    const raw = await get<string>(prefixFor(session.accountId) + "threads", chatStore)
    const threads = new Map((raw ? JSON.parse(raw) as Thread[] : []).map(thread => [thread.remoteId, thread]))
    const opened = new Map<string, { main: boolean; live: boolean }>()
    for (const viewer of viewers) {
      const id = viewer.threadId()
      if (id) opened.set(id, { main: viewer.main(), live: viewer.live() })
    }
    const isMain = (item: Item) => !!opened.get(item.job.threadId)?.main
    const ready = list.filter(({ lock, job, reply }) => {
      if (running.has(lock) || waiting.has(lock) || skipped.has(lock)) return false
      const view = opened.get(job.threadId)
      // 本页正在生成，或刚生成完还在写入历史。
      if (view?.live || reply && (liveReplies.has(lock) || settledReplies.has(job.messageId))) return false
      // 锁定和归档的会话等用户打开后再取。
      const thread = threads.get(job.threadId)
      return !!view || !thread?.custom?.locked && thread?.status !== "archived"
    }).sort((a, b) => Number(isMain(b)) - Number(isMain(a)) || Number(b.ready) - Number(a.ready))
    let count = [...running.values()].filter(main => !main).length
    for (const item of ready) {
      const main = isMain(item)
      if (!main && count >= pace.background) continue
      if (!main) count++
      void process(item, main)
    }
  }

  const retry = () => {
    if (document.visibilityState === "hidden") return
    skipped = new Set()
    schedule()
  }
  // 运行刚结束时历史还没写完，稍等再查。
  const requested = () => {
    skipped = new Set()
    schedule(pace.settle)
  }
  window.addEventListener("online", retry)
  document.addEventListener("visibilitychange", retry)
  recoveryEvents.addEventListener("scan", requested)
  void (async () => {
    // 先算出要回到哪个会话。开始取回后，这些记录会被本页占用。
    const pending = onPending ? await pendingThreads(session).catch(() => []) : []
    if (!current()) return
    if (pending.length) onPending?.(pending)
    schedule()
  })()
  return () => {
    controller.abort()
    clearTimeout(timer)
    window.removeEventListener("online", retry)
    document.removeEventListener("visibilitychange", retry)
    recoveryEvents.removeEventListener("scan", requested)
  }
}

/** 其他标签页正在恢复这个任务时不改检查点，留到以后。 */
async function guarded(session: Session, job: ReplyJob, work: () => Promise<boolean>) {
  const id = partOf(await savedMessage(session.accountId, job))?.id
  if (!id) return work()
  return navigator.locks.request("nwafu:task:" + id, { mode: "shared", ifAvailable: true }, lock => lock ? work() : false)
}
