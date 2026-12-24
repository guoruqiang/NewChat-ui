import type { ThreadMessage } from "@assistant-ui/react"
import { del, get, promisifyRequest, set } from "idb-keyval"
import { authStore, expireSession } from "@/features/auth/auth-store"
import { addUsage, recordUsage, usageChanges } from "@/features/usage/store"
import { branchImage, imageResult, parseImage, restoreRegion } from "./api/images"
import { collectRelay, dropRelay, expired, relayReady, requestViaRelay, userStopped } from "./api/relay"
import { getSession } from "./api/session"
import { anySignal } from "./compat"
import { showCollection } from "./image-progress"
import { chatStore, historyErrors, onHistoryRemoval, prefixFor, readMessages } from "./storage"
import { ApiError, type ChatRequest, type ImageMeta, type ImageTask, type Session } from "./types"

export type ImageJob = {
  id: string; threadId: string; parentId: string; messageId: string; keyId: string; created: number
  callId?: string; index?: number; batchSize?: number; originalId?: string
  meta: ImageMeta; counted?: boolean; image?: string; activity?: string
}

type Result = Awaited<ReturnType<typeof parseImage>>
const auth = (session: Session) => "Bearer " + session.apiKey
const owner = (session: Session) => session.keyId ?? session.accountId
const lockName = (id: string) => "nwafu:relay:" + id
const prefix = (account: string, thread?: string) => prefixFor(account) + "relay:" + (thread ? thread + ":" : "")
const key = (account: string, job: ImageJob) => prefix(account, job.threadId) + job.id
const failed = () => historyErrors.dispatchEvent(new Event("error"))
const detached = () => Object.assign(new DOMException("会话已切换", "AbortError"), { detach: true })

function jobs(account: string, thread?: string) {
  const start = prefix(account, thread)
  return chatStore("readonly", store =>
    promisifyRequest<ImageJob[]>(store.getAll(IDBKeyRange.bound(start, start + "\uffff"))))
}

// 单张最多画 10 分钟，画完后中继保留 1 小时。更早的图已经取不到，不再为它切换会话。
const collectable = 70 * 60_000

/** 仍有图片待取的会话，最近的在前。其他标签页正在生成或取回的不算。 */
export async function pendingThreads(session: Session) {
  const list = await jobs(session.accountId)
  if (!list.length) return []
  const { held } = await navigator.locks.query()
  const busy = new Set(held?.map(lock => lock.name))
  return list.filter(job => owner(session) === job.keyId && Date.now() - job.created < collectable && !busy.has(lockName(job.id)))
    .sort((a, b) => b.created - a.created).map(job => job.threadId)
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

export async function relayImage(session: Session, options: ChatRequest, body: object, meta: ImageMeta, task: ImageTask) {
  if (!await relayReady(options.signal)) return
  const id = crypto.randomUUID()
  const threadId = options.threadId
  const job: ImageJob | undefined = threadId && options.imageReply ? {
    id, threadId, ...options.imageReply, keyId: owner(session), created: Date.now(),
    originalId: task.originalId, callId: task.callId, index: task.index, batchSize: task.batchSize, meta: { ...meta, job: id },
  } : undefined
  const submit = async () => {
    if (session !== getSession()) throw detached()
    const controller = new AbortController()
    const signal = anySignal([controller.signal, options.signal])
    const off = authStore.subscribe(() => { if (getSession() !== session) controller.abort(detached()) })
    let clearing = false
    const stop = () => { if (userStopped(signal)) void dropRelay(id, auth(session)) }
    signal.addEventListener("abort", stop, { once: true })
    const remove = onHistoryRemoval(session.accountId, threadId, () => { clearing = true; controller.abort() })
    let persisted = false
    let received = false
    let result: Result | undefined
    try {
      if (job) {
        try { await set(key(session.accountId, job), job, chatStore); persisted = true }
        catch { failed() }
      }
      signal.throwIfAborted()
      const form = body instanceof FormData
      const response = await requestViaRelay({
        id, path: task.images?.length ? "/v1/images/edits" : "/v1/images/generations",
        signal, managedStop: true, authorization: auth(session), contentType: form ? undefined : "application/json",
        body: form ? body : JSON.stringify(body),
      })
      if (!response) {
        if (job && persisted) await del(key(session.accountId, job), chatStore).catch(failed)
        return
      }
      received = true
      result = await parseImage(response, signal, session.apiKey, options.imagePreview ? options.imageMessageId ?? options.imageReply?.messageId : undefined)
      signal.throwIfAborted()
      const delta = await restoreRegion(imageResult(result, job?.meta ?? meta), task.images?.[0], task.mask)
      if (job && persisted && delta.image) {
        job.image = delta.image
        job.activity = delta.activity
        try {
          if (await save(session, job, result)) await dropRelay(id, auth(session))
        } catch { failed() }
      } else {
        await recordUsage(session, meta.model, threadId, result.usage)
        if (result.svg) await recordUsage(session, result.svg.model, threadId, result.svg.usage, 0)
        if (!job || !delta.image) await dropRelay(id, auth(session))
        if (job && persisted) await del(key(session.accountId, job), chatStore).catch(failed)
      }
      return delta
    } catch (error) {
      // 账号切换、任务超时保留原编号。已明确返回错误的请求只计一次，不再重画。
      if (userStopped(signal) || !signal.aborted && (received || error instanceof ApiError && error.message === expired)) {
        if (!clearing && (!signal.aborted || getSession() === session)) await recordUsage(session, meta.model, threadId)
        if (job && persisted) await del(key(session.accountId, job), chatStore).catch(failed)
        if (received && !signal.aborted) await dropRelay(id, auth(session))
      }
      throw error
    } finally { off(); remove(); signal.removeEventListener("abort", stop) }
  }
  return job && navigator.locks ? navigator.locks.request(lockName(id), submit) : submit()
}

export async function removeImageJobs(account: string, thread?: string) {
  const session = getSession()
  const list = await jobs(account, thread)
  if (!list.length) return
  if (thread) await chatStore("readwrite", store => {
    for (const item of list) store.delete(key(account, item))
    return promisifyRequest(store.transaction)
  })
  if (session?.accountId === account) {
    for (const job of list) if (owner(session) === job.keyId) void dropRelay(job.id, auth(session))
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
    // 历史写入可能比取回记录先成功。此时保留编号，供下次读取用量并通知中继删除。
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

export async function recoverImages(session: Session, thread: string, signal: AbortSignal, refresh: () => Promise<void>, finished?: ThreadMessage) {
  if (!navigator.locks) return
  const list = await jobs(session.accountId, thread)
  const displayed = new Set(finished?.content.flatMap(part =>
    part.type === "image" ? [part.providerMetadata?.newchat?.job] : []))
  const pending = list.filter(job => owner(session) === job.keyId &&
    !(job.image && job.messageId === finished?.id && displayed.has(job.id)))
  await Promise.all(pending.map(item =>
    navigator.locks.request(lockName(item.id), { ifAvailable: true }, async lock => {
      if (!lock || signal.aborted || session !== getSession()) return
      const job = await get<ImageJob>(key(session.accountId, item), chatStore)
      if (!job || owner(session) !== job.keyId || job.threadId !== thread) return
      const hide = showCollection(job.parentId)
      const controller = new AbortController()
      const active = anySignal([controller.signal, signal])
      const off = onHistoryRemoval(session.accountId, thread, () => controller.abort())
      try {
        if (!job.image && !job.activity) {
          let result: Result | undefined
          try {
            const response = await collectRelay(job.id, auth(session), active)
            if (typeof response === "string") throw new ApiError("network", expired)
            const { featureEnabled } = await import("./chat-options")
            result = await parseImage(response, active, session.apiKey, featureEnabled("imagePreview") ? job.parentId : undefined)
            const delta = imageResult(result, job.meta)
            if (job.meta.region && job.originalId) {
              try {
                const [raw] = await readMessages(session.accountId, [thread])
                const messages = raw && JSON.parse(raw).messages.map(({ message }: { message: unknown }) => message)
                if (messages) await restoreRegion(delta, branchImage(messages, job.originalId))
              } catch { /* 原图丢失时保留本次结果 */ }
            }
            job.image = delta.image
            job.activity = delta.image ? delta.activity : "图片未保存到本机"
          } catch (error) {
            if (active.aborted || session !== getSession()) return
            const { publicError } = await import("@/runtime/tasks/state")
            job.activity = publicError(error, session)
            if (error instanceof ApiError && error.status === 401) expireSession(session, undefined, error)
          }
          if (active.aborted || !await save(session, job, result)) return
        }
        await dropRelay(job.id, auth(session))
        if (active.aborted || session !== getSession()) return
        const { mergeImage } = await import("./image-history")
        if (await mergeImage(session.accountId, job) && !active.aborted) await refresh()
      } finally { hide(); off() }
    })))
}
