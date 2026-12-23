import { anySignal } from "@/lib/compat"
import { ApiError } from "@/lib/types"

export type RelayRequest = {
  id: string; path: string; authorization: string; signal: AbortSignal
  body: BodyInit; contentType?: string // 表单不填，由浏览器带上分隔符。
}
const relayUrl = (id: string, path = "") => "/relay/" + id + path
// 中继最多 25 秒回应一次。更久没有数据说明连接已失效，常见于手机切换网络。
export const timing = { stall: 40_000, period: 5 * 60_000, patience: 20 * 60_000 }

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

/** 经中继请求图片。返回 undefined 表示中继没有接收，可以直连。 */
export async function requestViaRelay(request: RelayRequest): Promise<Response | undefined> {
  const { id, authorization, signal } = request
  let unsure: unknown
  try {
    try {
      if (!await submitRelay(request)) return
    } catch (error) {
      signal.throwIfAborted()
      unsure = error
    }
    // 提交结果不明时也先查询。不能直连，否则可能重复扣费。
    const response = await collectRelay(id, authorization, signal)
    if (!response) throw unsure ?? new ApiError("network", "图片已过期或中继已重启，无法取回。渠道可能已计费。")
    return response
  } catch (error) {
    if (signal.aborted) void dropRelay(id, authorization)
    throw error
  }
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

/** 取回结果，状态码和正文与上游一致。中继没有这个编号时返回 undefined。断线时一直重试，直到持续断线超过 20 分钟。 */
export async function collectRelay(id: string, authorization: string, signal: AbortSignal) {
  let failed = 0
  let since = 0
  for (;;) {
    signal.throwIfAborted()
    try {
      const { state, status, result } = await guarded(signal, timing.stall, async (current, touch) => {
        const response = await fetch(relayUrl(id), { signal: current, headers: { authorization }, credentials: "omit", cache: "no-store" })
        const state = response.headers.get("x-relay")
        if (state !== "done") return { state, status: response.status }
        // 先读完正文。传到一半断线时按断线处理，重新取。
        const chunks: Uint8Array[] = []
        const reader = response.body?.getReader()
        for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
          chunks.push(part.value)
          touch()
        }
        const body = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
        let offset = 0
        for (const chunk of chunks) {
          body.set(chunk, offset)
          offset += chunk.length
        }
        return { state, status: response.status, result: new Response(body.length ? body : null, {
          status: Number(response.headers.get("x-relay-status")),
          headers: { "content-type": response.headers.get("content-type") ?? "" },
        }) }
      })
      if (result) return result
      if (state === "none") return
      if (state !== "pending") throw new ApiError("network", "中继暂时不可用。", status)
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
