import { ApiError } from "@/lib/types"

export const compactionTrigger = { type: "compaction_trigger" }

// Codex 每次都带 instructions。不带时有的上游会塞进自己的默认说明，压缩后只记得最后一条。
const instructions = "你是通用聊天助手，遵循系统消息和用户的要求。对话中已经确定的事实（人名、数字、日期、编号、名称）和用户的要求，无论出自哪一方、出现在多早，都要完整记住，之后会用到。"

/** 压缩请求和之后带着压缩结果的请求都要加的参数，上游按编号固定会话。 */
export const compactionParams = (key?: string) => key ? { prompt_cache_key: key, instructions } : {}

/** 与上面的参数配套的请求头。压缩请求另外声明支持官方压缩，不带时常被当成普通提问。 */
export function compactionHeaders(body: { prompt_cache_key?: string; input?: object[] }): Record<string, string> {
  if (!body.prompt_cache_key) return {}
  return { "session-id": body.prompt_cache_key, ...body.input?.at(-1) === compactionTrigger && { "x-codex-beta-features": "remote_compaction_v2" } }
}

/** 官方压缩的结果。data 是密文，只有生成它的上游能读，靠 key 让后续请求固定在同一上游。 */
export type Compaction = { key: string; id?: string; data: string }

// 与请求输入里的 compaction 逐项对应。original 是被代替的原文，kept 是其中一并保留的部分。
const entries = new WeakMap<object, { key: string; kept: readonly object[]; original(): object[] }>()
const refused = new Set<string>()
/** 上游已拒绝读取的压缩结果，本页不再使用。 */
export const isRefused = (key: string) => refused.has(key)

export function compactionItem({ key, id, data }: Compaction, kept: readonly object[], original: () => object[]) {
  const item = { type: "compaction", id, encrypted_content: data }
  entries.set(item, { key, kept, original })
  return item
}

export const compactionKey = (input: readonly object[]) => input.map(item => entries.get(item)?.key).find(Boolean)

/** 上游读不了压缩结果，或固定的渠道已不可用。请求没有执行，可以换回原文再发。 */
export const isUnreadable = (error: unknown) => error instanceof ApiError && error.kind !== "auth" &&
  /encrypted[ _]content|session_binding/i.test(error.serverMessage ?? "")

export function restoreOriginal(input: object[]) {
  let found = false
  for (let item; (item = input.find(value => entries.has(value)));) {
    const { key, kept, original } = entries.get(item)!
    refused.add(key)
    found = true
    input.splice(0, input.length, ...input.flatMap(value => value === item ? original() : kept.includes(value) ? [] : [value]))
  }
  return found
}
