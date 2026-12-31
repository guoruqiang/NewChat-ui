import { anySignal } from "@/lib/compat"
import { ApiError } from "@/lib/types"
import { isAbortError, LostReply, networkError, responseError } from "./errors"

export type JobKind = "responses" | "chat" | "image" | "edit"
export type Job = {
  id: string; kind: JobKind; apiKey: string; signal: AbortSignal
  body: string | FormData; headers?: Record<string, string>
  /** 回答已进行到一半。断网时还没有发出，等联网后再发，不立刻报错。 */
  patient?: boolean
}
type Options = {
  /** 提交已被受理。结果不明时，查不到要多等一会儿才能下结论。 */
  sure?: boolean
  /** 不是用户正在看的内容，连接不够时排在后面。 */
  background?: boolean
  /** 第一次确认后端已有这个编号。 */
  accepted?(): void
  /** 没有读完，与上游返回的错误区分开。gone 表示后端已没有这个编号，否则只是一直连不上，以后还能取。 */
  failed?(gone: boolean): void
}

// 后端最多 25 秒回应一次。更久没有数据说明连接已失效，常见于手机切换网络。
export const timing = { stall: 40_000, patience: 60 * 60_000, retry: 1000, unknown: 30_000 }

const jobUrl = (id: string, query = "") => "/backend/jobs/" + id + query
const stateOf = (response: Response) => response.headers.get("x-job-state")
const known = { credentials: "omit", redirect: "error", cache: "no-store" } as const

export function userStopped(signal: AbortSignal) {
  return signal.aborted && isAbortError(signal.reason) && !signal.reason?.detach
}

function sizeOf(body: string | FormData) {
  if (typeof body === "string") return body.length
  let size = 0
  for (const value of body.values()) size += value instanceof Blob ? value.size : value.length
  return size
}

/** 提交一次，从不重发。返回是否确定已受理。后端明确没有受理时抛出原因，此时没有产生费用。 */
export async function submitJob({ id, kind, apiKey, signal, body, headers, patient }: Job) {
  signal.throwIfAborted()
  while (navigator.onLine === false) {
    if (!patient) throw networkError(undefined)
    await pause(15_000, signal)
  }
  const stalled = new AbortController()
  // 上传看不到进度。按每秒 25 KB 估算，慢速网络上传图片也不会被误判为断线。
  const timer = setTimeout(() => stalled.abort(), timing.stall + sizeOf(body) / 25)
  try {
    const response = await fetch(jobUrl(id, "?kind=" + kind), {
      ...known, method: "PUT", body, signal: anySignal([signal, stalled.signal]),
      headers: { ...headers, Authorization: "Bearer " + apiKey, ...typeof body === "string" && { "Content-Type": "application/json" } },
    })
    const state = stateOf(response)
    if (response.status === 202 && state) return true
    if (state === "none") throw await responseError(response)
    // 外层代理嫌请求体太大时直接回答，请求没有送到后端。
    if (response.status === 413) {
      throw new ApiError("server", "反向代理限制了请求大小，请求没有发出。请联系管理员调大 /backend/ 的上限。", 413)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ApiError) throw error
  } finally { clearTimeout(timer) }
  // 回执可能丢失，请求也可能正在处理。只按原编号查询。
  return false
}

type Piece = { done: boolean; status: number; type: string; read(): Promise<Uint8Array | undefined>; close(): void }

/** 取回结果，状态码、类型和正文与上游一致。收到一段就交出一段，断线后从已收到的位置接着取。没有这个编号时返回空。 */
export async function collectJob(id: string, apiKey: string, signal: AbortSignal, options: Options = {}): Promise<Response | undefined> {
  let offset = 0
  // 连续断线或查不到的起始时间，收到任何数据后重新计算。
  let failures = 0
  let since = 0
  let missing = 0
  let told = false
  async function retry(error: unknown, from: number, limit: number, gone = false) {
    if (Date.now() - from >= limit) {
      options.failed?.(gone)
      throw isAbortError(error) ? new ApiError("network", "连接长时间没有数据。") : networkError(error)
    }
    await pause(Math.min(15_000, timing.retry * 2 ** failures++), signal)
  }

  async function request(): Promise<Piece | "pending" | "none"> {
    const release = await slot(options.background ? 1 : 0, signal)
    const stalled = new AbortController()
    // 只在等网络时计时。界面处理得慢，或页面被冻结时没有读取，都不算断线。
    async function wait<T>(run: () => Promise<T>) {
      const timer = setTimeout(() => stalled.abort(new ApiError("network", "连接长时间没有数据。")), timing.stall)
      try { return await run() } finally { clearTimeout(timer) }
    }
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    const close = () => {
      signal.removeEventListener("abort", close)
      release()
      stalled.abort()
      void reader?.cancel().catch(() => {})
    }
    // 没有正在读取时也要在中止后立即让出连接。
    signal.addEventListener("abort", close)
    try {
      const response = await wait(() => fetch(jobUrl(id, "?from=" + offset), {
        ...known, headers: { Authorization: "Bearer " + apiKey }, signal: anySignal([signal, stalled.signal]),
      }))
      const state = stateOf(response)
      if (state === "partial" || state === "done") {
        reader = response.body?.getReader()
        return {
          done: state === "done", status: Number(response.headers.get("x-job-status")), type: response.headers.get("x-job-type") ?? "", close,
          read: () => wait(async () => (await reader?.read())?.value),
        }
      }
      close()
      if (state === "pending") return "pending"
      if (state === "none") return "none"
      // 代理没有把地址转给后端时，会回答网页或 404。不确定受理过就按查不到处理，否则当作暂时连不上。
      if (!state && response.status < 500 && !told && !options.sure) return "none"
      throw new ApiError("network", "后端暂时不可用。", response.status)
    } catch (error) {
      close()
      throw error
    }
  }

  /** 等到有新内容或结束。 */
  async function next() {
    for (;;) {
      signal.throwIfAborted()
      try {
        const piece = await request()
        if (piece !== "none" && !told) {
          told = true
          options.accepted?.()
        }
        if (piece === "pending") {
          failures = since = missing = 0
          continue
        }
        if (piece !== "none") return piece
      } catch (error) {
        signal.throwIfAborted()
        since ||= Date.now()
        await retry(error, since, timing.patience)
        continue
      }
      if (told || options.sure) return
      missing ||= Date.now()
      await retry(new LostReply(), missing, timing.unknown, true)
    }
  }

  let piece = await next()
  if (!piece) return
  const { type } = piece
  const status = piece.status >= 200 && piece.status <= 599 ? piece.status : 502
  const close = () => piece?.close()
  const headers = { "Content-Type": type }
  if ([204, 205, 304].includes(status)) {
    close()
    return new Response(null, { status, headers })
  }
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          piece ??= await next()
          if (!piece) {
            options.failed?.(true)
            throw new LostReply()
          }
          const { done } = piece
          let part: Uint8Array | undefined
          try {
            part = await piece.read()
          } catch (error) {
            close()
            piece = undefined
            signal.throwIfAborted()
            since ||= Date.now()
            await retry(error, since, timing.patience)
            continue
          }
          if (part) {
            offset += part.length
            failures = since = 0
            return controller.enqueue(part)
          }
          close()
          piece = undefined
          if (done) return controller.close()
        }
      } catch (error) {
        close()
        controller.error(error)
      }
    },
    cancel: close,
  }, { highWaterMark: 0 }), { status, headers })
}

/** 提交并读取。返回的响应与直连上游时相同。 */
export async function requestJob(job: Job, options?: Options): Promise<Response> {
  const sure = await submitJob(job)
  if (sure) options?.accepted?.()
  const response = await collectJob(job.id, job.apiKey, job.signal, { ...options, sure, accepted: sure ? undefined : options?.accepted })
  if (response) return response
  options?.failed?.(true)
  throw new LostReply()
}

/** 已存进本机，或用户停止生成。断网时等联网后补发，仍失败就由后端到期清理。 */
export function dropJob(id: string, apiKey: string): Promise<void> {
  return fetch(jobUrl(id), {
    ...known, method: "DELETE", headers: { Authorization: "Bearer " + apiKey }, keepalive: true, signal: AbortSignal.timeout(5000),
  }).then(() => {}, () => {
    if (navigator.onLine === false) window.addEventListener("online", () => void dropJob(id, apiKey), { once: true })
  })
}

// HTTP/1.1 下浏览器对每个站点最多开 6 条连接。读取会一直占着连接，留出两条给提交和停止。
const readers = { limit: 4, active: 0, waiting: [] as { rank: number; start(): void }[] }
function multiplexed() {
  const [entry] = performance.getEntriesByType?.("navigation") ?? []
  return /^h[23]/.test((entry as PerformanceNavigationTiming | undefined)?.nextHopProtocol ?? "")
}

async function slot(rank: number, signal: AbortSignal) {
  if (multiplexed()) return () => {}
  if (readers.active >= readers.limit) {
    await new Promise<void>((resolve, reject) => {
      const entry = { rank, start() { signal.removeEventListener("abort", abort); resolve() } }
      const abort = () => {
        readers.waiting.splice(readers.waiting.indexOf(entry), 1)
        reject(signal.reason)
      }
      signal.addEventListener("abort", abort, { once: true })
      readers.waiting.push(entry)
    })
  } else readers.active++
  let held = true
  return () => {
    if (!held) return
    held = false
    // 名额直接交给下一个，前台优先，同级按先后。
    const { waiting } = readers
    const next = waiting.find(entry => !entry.rank) ?? waiting[0]
    if (!next) return void readers.active--
    waiting.splice(waiting.indexOf(next), 1)
    next.start()
  }
}

// 回到前台或恢复网络时立即重试，不等计时结束。
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      window.removeEventListener("online", wake)
      document.removeEventListener("visibilitychange", wake)
    }
    const wake = () => {
      if (document.visibilityState !== "visible") return
      stop()
      resolve()
    }
    const abort = () => {
      stop()
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      stop()
      resolve()
    }, ms)
    signal.addEventListener("abort", abort, { once: true })
    window.addEventListener("online", wake)
    document.addEventListener("visibilitychange", wake)
  })
}
