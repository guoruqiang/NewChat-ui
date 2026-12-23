import { anySignal } from "@/lib/compat"
import { isAbortError } from "@/lib/api/errors"
import { ApiError } from "@/lib/types"

export type RelayRequest = {
  id: string; path: string; authorization: string; signal: AbortSignal
  body: BodyInit; contentType?: string // 表单不填，由浏览器带上分隔符。
}
const relayUrl = (id: string, path = "") => "/relay/" + id + path
// 中继最多 25 秒回应一次。更久没有数据说明连接已失效，常见于手机切换网络。
export const timing = { stall: 40_000, period: 5 * 60_000, patience: 60 * 60_000 }
const expired = "图片已过期或中继已重启，无法取回。渠道可能已计费。"

async function guarded<T>(signal: AbortSignal, ms: number, run: (signal: AbortSignal, touch: () => void) => Promise<T>) {
  const stalled = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const touch = () => {
    clearTimeout(timer)
    timer = setTimeout(() => stalled.abort(new ApiError("network", "连接长时间没有数据。")), ms)
  }
  touch()
  try {
    return await run(anySignal([signal, stalled.signal]), touch)
  } finally {
    clearTimeout(timer)
  }
}

/** 经中继请求图片。返回 undefined 表示上游没有收到请求，可以直连。 */
export async function requestViaRelay(request: RelayRequest): Promise<Response | undefined> {
  const { id, authorization, signal } = request
  let unsure: unknown
  // 只有用户点停止才删除。切换账号（detach）、任务到时限或长时间没有数据时保留，回来还能取。
  signal.addEventListener("abort", () => {
    const { reason } = signal
    if (isAbortError(reason) && !(reason as { detach?: boolean }).detach) void dropRelay(id, authorization)
  }, { once: true })
  try {
    if (!await submitRelay(request)) return
  } catch (error) {
    signal.throwIfAborted()
    unsure = error
  }
  // 提交结果不明时也先查询。不能直连，否则可能重复扣费。
  const response = await collectRelay(id, authorization, signal)
  if (response === "refused") return
  if (response === "none") throw unsure ?? new ApiError("network", expired)
  return response
}

/** 返回 false 表示中继明确没有接收。结果不明时抛错。 */
export async function submitRelay({ id, path, authorization, signal, body, contentType }: RelayRequest) {
  const started = Date.now()
  const headers: Record<string, string> = { authorization, ...contentType && { "content-type": contentType } }
  for (let attempt = 0; ; attempt++) {
    try {
      // 表单含参考图，上传看不到进度，时限放宽。
      const response = await guarded(signal, typeof body === "string" ? timing.stall : timing.period, current =>
        fetch(relayUrl(id, path), { method: "POST", signal: current, headers, body, credentials: "omit" }))
      const state = response.headers.get("x-relay")
      // 外层代理返回 5xx 时，中继可能已经接收，用原编号再确认一次。
      if (!state && response.status >= 500) throw new ApiError("network", "中继暂时不可用。", response.status)
      return state === "pending"
    } catch (error) {
      signal.throwIfAborted()
      if (attempt === 3) throw error
      await pause(1000 * 2 ** attempt, signal)
      // 编号还在中继里时，重复提交只会请求一次。页面冻结很久后编号可能已过期，再提交会重复扣费。
      if (Date.now() - started > timing.period) throw error
    }
  }
}

/** 取回结果，状态码、类型和正文与上游一致。事件流边画边返回，断线后从已收到的位置接着取。刷新页面后也用它，从头取。 */
export async function collectRelay(id: string, authorization: string, signal: AbortSignal): Promise<Response | "none" | "refused"> {
  let next = await poll(id, authorization, signal, 0)
  if (next.state === "none" || next.state === "refused") return next.state
  let offset = 0
  const { status, type } = next
  if (next.state === "done" && !next.body.length) return new Response(null, { status, headers: { "content-type": type } })
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (offset) next = await poll(id, authorization, signal, offset)
        if (next.state === "none" || next.state === "refused") throw new ApiError("network", expired)
        if (next.body.length) controller.enqueue(next.body)
        offset += next.body.length
        if (next.state === "done") controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  }, { highWaterMark: 0 }), { status, headers: { "content-type": type } })
}

type Piece = { state: string; status: number; type: string; body: Uint8Array<ArrayBuffer> }

// 等到有新内容或结束。断线时一直重试，直到持续断线超过 1 小时，此时中继也已删除图片。
async function poll(id: string, authorization: string, signal: AbortSignal, offset: number): Promise<Piece> {
  let failed = 0
  let since = 0
  for (;;) {
    signal.throwIfAborted()
    try {
      const piece = await guarded(signal, timing.stall, async (current, touch): Promise<Piece> => {
        const response = await fetch(relayUrl(id, "?from=" + offset), { signal: current, headers: { authorization }, credentials: "omit", cache: "no-store" })
        const { headers } = response
        // 先读完这一段。传到一半断线时丢弃，重新取。
        const chunks: Uint8Array[] = []
        const reader = response.body?.getReader()
        for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
          chunks.push(part.value)
          touch()
        }
        const body = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
        let start = 0
        for (const chunk of chunks) {
          body.set(chunk, start)
          start += chunk.length
        }
        const state = headers.get("x-relay")
        if (!state) throw new ApiError("network", "中继暂时不可用。", response.status)
        return { state, body, status: Number(headers.get("x-relay-status")), type: headers.get("x-relay-type") ?? "" }
      })
      if (piece.state !== "pending") return piece
      failed = 0
      since = 0
    } catch (error) {
      signal.throwIfAborted()
      since ||= Date.now()
      if (Date.now() - since > timing.patience) throw error
      await pause(Math.min(15_000, 1000 * 2 ** failed++), signal)
    }
  }
}

/** 图片已存进本机，或用户停止生成。失败时由中继到期清理。 */
export function dropRelay(id: string, authorization: string) {
  return fetch(relayUrl(id), { method: "DELETE", headers: { authorization }, credentials: "omit", keepalive: true }).then(() => {}, () => {})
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
