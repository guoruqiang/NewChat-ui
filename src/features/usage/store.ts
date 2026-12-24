import { get, promisifyRequest } from "idb-keyval"
import { chatStore, historyErrors, prefixFor } from "@/lib/storage"
import type { ChatDelta, Session } from "@/lib/types"
import { redactCredentials } from "@/runtime/tasks/redact"

type Tokens = NonNullable<ChatDelta["usage"]>
export const usageChanges = new EventTarget()
export type Usage = Tokens & { day: string; model: string; threadId: string; requests: number }

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

export function parseUsage(value: unknown) {
  if (!value || typeof value !== "object") return
  const data = value as Record<string, unknown>
  const details = data.output_tokens_details ?? data.completion_tokens_details
  if (![data.input_tokens, data.output_tokens, data.prompt_tokens, data.completion_tokens].some(Number.isSafeInteger)) return
  return {
    input: count(data.input_tokens ?? data.prompt_tokens),
    output: count(data.output_tokens ?? data.completion_tokens),
    reasoning: count(details && typeof details === "object" && "reasoning_tokens" in details && details.reasoning_tokens),
  }
}

export function firstDay(days: number) {
  const date = new Date()
  date.setDate(date.getDate() - days + 1)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-")
}

function recent(rows: unknown): Usage[] {
  const start = firstDay(90)
  return Array.isArray(rows) ? rows.filter(row => typeof row?.day === "string" && row.day >= start &&
    typeof row.model === "string" && typeof row.threadId === "string" &&
    [row.requests, row.input, row.output, row.reasoning].every(n => n === count(n))) : []
}

export async function readUsage(account: string) {
  return recent(await get(prefixFor(account) + "usage", chatStore))
}

// 图片记录与本机用量在同一事务里提交，页面关闭后取回不会重复记账。
export async function addUsage(store: IDBObjectStore, session: Session, model: string, threadId = "", usage?: Tokens, requests = 1) {
  const day = firstDay(1)
  const key = prefixFor(session.accountId) + "usage"
  model = redactCredentials(model, session.apiKey)
  threadId = redactCredentials(threadId, session.apiKey)
  const rows = recent(await promisifyRequest(store.get(key)))
  const row = rows.find(r => r.day === day && r.model === model && r.threadId === threadId)
  if (row) {
    row.requests += requests
    if (usage) {
      row.input += usage.input
      row.output += usage.output
      row.reasoning += usage.reasoning
    }
  } else rows.push({ day, model, threadId, requests, input: 0, output: 0, reasoning: 0, ...usage })
  store.put(rows, key)
}

export async function recordUsage(session: Session, model: string, threadId = "", usage?: Tokens, requests = 1) {
  try {
    await chatStore("readwrite", async store => {
      const done = promisifyRequest(store.transaction)
      await addUsage(store, session, model, threadId, usage, requests)
      await done
    })
    usageChanges.dispatchEvent(new Event(session.accountId))
  } catch {
    historyErrors.dispatchEvent(new Event("error"))
  }
}
