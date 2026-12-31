import { del, get, promisifyRequest, set } from "idb-keyval"
import { authStore, expireSession } from "@/features/auth/auth-store"
import { addUsage, recordUsage, usageChanges } from "@/features/usage/store"
import { branchImage, imageResult, parseImage, restoreRegion } from "./api/images"
import { collectJob, dropJob, requestJob, userStopped } from "./api/backend"
import { LostReply } from "./api/errors"
import { getSession } from "./api/session"
import { anySignal } from "./compat"
import { showCollection } from "./image-progress"
import { chatStore, historyErrors, onHistoryRemoval, prefixFor, readMessages } from "./storage"
import { ApiError, type ChatDelta, type ChatRequest, type ImageMeta, type ImageTask, type Session } from "./types"

export type ImageJob = {
  id: string; threadId: string; parentId: string; messageId: string; keyId: string; created: number
  callId?: string; index?: number; batchSize?: number; originalId?: string
  meta: ImageMeta; counted?: boolean; image?: string; activity?: string
}

type Result = Awaited<ReturnType<typeof parseImage>>
const owner = (session: Session) => session.keyId ?? session.accountId
export const lockName = (id: string) => "nwafu:relay:" + id
const prefix = (account: string, thread?: string) => prefixFor(account) + "relay:" + (thread ? thread + ":" : "")
const key = (account: string, job: ImageJob) => prefix(account, job.threadId) + job.id
const failed = () => historyErrors.dispatchEvent(new Event("error"))
const detached = () => Object.assign(new DOMException("会话已切换", "AbortError"), { detach: true })

export function listImages(account: string, thread?: string) {
  const start = prefix(account, thread)
  return chatStore("readonly", store =>
    promisifyRequest<ImageJob[]>(store.getAll(IDBKeyRange.bound(start, start + "\uffff"))))
}

// 先等待图片和本次用量一起落入本机。写入失败时绝不确认删除，等刷新后重取。
async function save(session: Session, job: ImageJob, result?: Result) {
  const id = key(session.accountId, job)
  const stored = await chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    try {
      const current = await promisifyRequest<ImageJob | undefined>(store.get(id))
      if (!current) return false // 用户已删除会话
      if (!current.counted) {
        await addUsage(store, session, job.meta.model, job.threadId, result?.usage)
        if (result?.svg) await addUsage(store, session, result.svg.model, job.threadId, result.svg.usage, 0)
      }
      store.put({ ...job, counted: true }, id)
      await done
      return true
    } catch (error) {
      // put 同步抛错时 IndexedDB 不会自动撤销前面已经排队的用量写入。
      try { store.transaction.abort() } catch { /* 异步错误可能已中止事务 */ }
      await done.catch(() => {})
      throw error
    }
  })
  if (stored) usageChanges.dispatchEvent(new Event(session.accountId))
  return stored
}

export async function drawImage(session: Session, options: ChatRequest, body: object, meta: ImageMeta, task: ImageTask): Promise<ChatDelta> {
  const id = crypto.randomUUID()
  const threadId = options.threadId
  const reply = options.reply
  const job: ImageJob | undefined = threadId && reply ? {
    id, threadId, parentId: reply.parentId, messageId: reply.messageId, keyId: owner(session), created: Date.now(),
    originalId: task.originalId, callId: task.callId, index: task.index, batchSize: task.batchSize, meta: { ...meta, job: id },
  } : undefined
  const submit = async () => {
    if (session !== getSession()) throw detached()
    const controller = new AbortController()
    const signal = anySignal([controller.signal, options.signal])
    const off = authStore.subscribe(() => { if (getSession() !== session) controller.abort(detached()) })
    let clearing = false
    const stop = () => { if (userStopped(signal)) void dropJob(id, session.apiKey) }
    signal.addEventListener("abort", stop, { once: true })
    const remove = onHistoryRemoval(session.accountId, threadId, () => { clearing = true; controller.abort() })
    let persisted = false
    let received = false
    let unread: "gone" | "unreachable" | undefined
    let result: Result | undefined
    try {
      if (job) {
        try { await set(key(session.accountId, job), job, chatStore); persisted = true }
        catch { failed() }
      }
      signal.throwIfAborted()
      const response = await requestJob({
        id, kind: task.images?.length ? "edit" : "image", signal, apiKey: session.apiKey, patient: !!task.callId,
        body: body instanceof FormData ? body : JSON.stringify(body),
      }, { failed: gone => { unread = gone ? "gone" : "unreachable" } })
      received = true
      result = await parseImage(response, signal, session.apiKey, options.imagePreview ? options.imageMessageId ?? reply?.messageId : undefined)
      signal.throwIfAborted()
      const delta = await restoreRegion(imageResult(result, job?.meta ?? meta), task.images?.[0], task.mask)
      if (job && persisted && delta.image) {
        job.image = delta.image
        job.activity = delta.activity
        try {
          if (await save(session, job, result)) await dropJob(id, session.apiKey)
        } catch { failed() }
      } else {
        await recordUsage(session, meta.model, threadId, result.usage)
        if (result.svg) await recordUsage(session, result.svg.model, threadId, result.svg.usage, 0)
        if (!job || !delta.image) await dropJob(id, session.apiKey)
        if (job && persisted) await del(key(session.accountId, job), chatStore).catch(failed)
      }
      return delta
    } catch (error) {
      // 账号切换、任务超时或一直连不上时保留原编号，以后再取。已明确返回错误的请求只计一次，不再重画。后端没有受理的不计。
      if (userStopped(signal) || !signal.aborted && unread !== "unreachable") {
        const count = signal.aborted ? getSession() === session : received || unread === "gone"
        if (!clearing && count) await recordUsage(session, meta.model, threadId)
        if (job && persisted) await del(key(session.accountId, job), chatStore).catch(failed)
        if (received && !signal.aborted) await dropJob(id, session.apiKey)
      }
      throw error
    } finally { off(); remove(); signal.removeEventListener("abort", stop) }
  }
  return job && navigator.locks ? navigator.locks.request(lockName(id), submit) : submit()
}

export async function removeImageJobs(account: string, thread?: string) {
  const session = getSession()
  const list = await listImages(account, thread)
  if (!list.length) return
  if (thread) await chatStore("readwrite", store => {
    for (const item of list) store.delete(key(account, item))
    return promisifyRequest(store.transaction)
  })
  if (session?.accountId === account) {
    for (const job of list) if (owner(session) === job.keyId) void dropJob(job.id, session.apiKey)
  }
}

// 运行时已经保存了同一个 job 的最终图，才删除原来的恢复记录。
export async function settleImages(account: string, thread: string, raw: string) {
  const repo = JSON.parse(raw)
  const ids = new Set<string>()
  for (const { message } of repo.messages) {
    for (const part of message.content) if (part.type === "image" && part.providerMetadata?.newchat?.job)
      ids.add(part.providerMetadata.newchat.job)
  }
  if (ids.size) await chatStore("readwrite", store => {
    // 历史写入可能比取回记录先成功。此时保留编号，供下次读取用量并通知后端删除。
    const start = prefix(account, thread)
    const cursor = store.openCursor(IDBKeyRange.bound(start, start + "\uffff"))
    cursor.onsuccess = () => {
      const item = cursor.result
      if (!item) return
      if (ids.has(String(item.key).slice(start.length)) && item.value.counted && item.value.image) item.delete()
      item.continue()
    }
    return promisifyRequest(store.transaction)
  })
}

/** 取回一张图片并合入历史。调用前须持有这张图的锁。返回是否已处理完，仍需以后再取时返回 false。 */
export async function recoverImage(session: Session, item: ImageJob, signal: AbortSignal, background = true) {
  const job = await get<ImageJob>(key(session.accountId, item), chatStore)
  if (!job) return true
  const hide = showCollection(job.parentId)
  const controller = new AbortController()
  const active = anySignal([controller.signal, signal])
  const off = onHistoryRemoval(session.accountId, job.threadId, () => controller.abort())
  try {
    if (!job.image && !job.activity) {
      let result: Result | undefined
      let expired: ApiError | undefined
      let unreachable = false
      try {
        const response = await collectJob(job.id, session.apiKey, active, {
          sure: true, background, failed: gone => { unreachable = !gone },
        })
        if (!response) throw new LostReply()
        const { featureEnabled } = await import("./chat-options")
        result = await parseImage(response, active, session.apiKey, featureEnabled("imagePreview") ? job.parentId : undefined)
        const delta = imageResult(result, job.meta)
        if (job.meta.region && job.originalId) {
          try {
            const [raw] = await readMessages(session.accountId, [job.threadId])
            const messages = raw && JSON.parse(raw).messages.map(({ message }: { message: unknown }) => message)
            if (messages) await restoreRegion(delta, branchImage(messages, job.originalId))
          } catch { /* 原图丢失时保留本次结果 */ }
        }
        job.image = delta.image
        job.activity = delta.image ? delta.activity : "图片未保存到本机"
      } catch (error) {
        if (active.aborted || unreachable || session !== getSession()) return controller.signal.aborted
        const { publicError } = await import("@/runtime/tasks/state")
        job.activity = publicError(error, session)
        if (error instanceof ApiError && error.status === 401) expired = error
      }
      if (active.aborted || !await save(session, job, result)) return controller.signal.aborted
      // 先记下结果再让登录失效，否则重新登录后又会取到同一个 401。
      if (expired) expireSession(session, undefined, expired)
    }
    await dropJob(job.id, session.apiKey)
    if (active.aborted) return controller.signal.aborted
    const { mergeImage } = await import("./image-history")
    return await mergeImage(session.accountId, job)
  } finally { hide(); off() }
}
