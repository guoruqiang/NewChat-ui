import { apiClient } from "@/lib/api/client"
import type { Compaction } from "@/lib/api/compaction"
import { anySignal } from "@/lib/compat"
import { ApiError, type ChatRequest, type WireMessage } from "@/lib/types"
import { contextCharacters } from "./context"

// 有的渠道首字要等几分钟，再久就按失败处理。
const patience = 4 * 60_000
type Target = Pick<ChatRequest, "model" | "threadId" | "signal">

/** 请上游执行一次官方压缩。偶尔会被当成普通提问，或碰上渠道临时出错，此时再请求一次。 */
export async function compactInput({ signal, ...target }: Target, messages: WireMessage[], input?: object[]): Promise<Compaction> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(new ApiError("network", "等待压缩结果超时。")), patience)
    const combined = anySignal([signal, timeout.signal])
    try {
      for await (const delta of apiClient.streamChat({ ...target, signal: combined, enabledTools: [], messages, compact: { input } }))
        if (delta.compaction) return delta.compaction
      combined.throwIfAborted()
    } catch (error) {
      if (attempt > 1 || combined.aborted || !(error instanceof ApiError && error.status && error.status >= 500)) throw error
    } finally { clearTimeout(timer) }
  }
  throw new ApiError("server", "上游没有执行压缩，请稍后重试。")
}

/**
 * 压缩一段历史，通常一次请求完成。最近的回答常使它略微超过上限，仍先整份发送。
 * 超出很多或上游说太长时，先压缩前面的部分，再带上结果压缩其余部分。
 */
export async function compactHistory(target: Target, messages: WireMessage[], limit: number): Promise<Compaction> {
  const size = contextCharacters(messages)
  let failure: unknown
  if (size <= limit * 1.5) {
    try {
      return await compactInput(target, messages)
    } catch (error) {
      if (!(error instanceof ApiError && error.kind === "context")) throw error
      failure = error
      limit = Math.min(limit, size) / 2
    }
  }
  let end = 0
  for (let total = 0; end < messages.length; end++) {
    const next = contextCharacters([messages[end]])
    if (total && total + next > limit) break
    total += next
  }
  if (end === messages.length) {
    if (failure) throw failure
    return compactInput(target, messages)
  }
  const sent = messages.slice(0, end)
  const compaction = await compactHistory(target, sent, limit)
  return compactHistory(target, [{ role: "user", content: "", compaction: { ...compaction, kept: 0, original: () => sent } }, ...messages.slice(end)], limit)
}

// 不计图片和密文，它们不按字符占用上下文。
const plain = (key: string, value: unknown) =>
  key === "image_url" || key === "encrypted_content" || key === "id" ? undefined : value
export const wireSize = (items: readonly object[]) => JSON.stringify(items, plain).length
