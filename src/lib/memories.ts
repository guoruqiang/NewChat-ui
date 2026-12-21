import { get } from "idb-keyval"
import { getSession } from "./api/session"
import { chatStore, prefixFor } from "./storage"
import { redactCredentials } from "@/runtime/tasks/redact"

export type Memory = { id: string; text: string; created: number; source: string; review?: boolean }
export const memoryLimit = "导入后记忆将超过 100 条。请先整理记忆，再重新导入。"
export const validText = (text: unknown): text is string =>
  typeof text === "string" && !!text.trim() && Array.from(text).length <= 200

export function validMemory(item: unknown): item is Memory {
  if (!item || typeof item !== "object") return false
  const { id, text, created, source, review } = item as Partial<Memory>
  return typeof id === "string" && !!id && validText(text) && typeof source === "string" && !!source &&
    typeof created === "number" && created > 0 && Number.isSafeInteger(created) &&
    (review === undefined || typeof review === "boolean")
}

export function parseMemories(raw: unknown, key?: string): Memory[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || !raw.every(validMemory) || raw.length > 100) throw new Error("memories")
  return raw.map(({ id, text, created, source, review }) => ({ id, text: redactCredentials(text, key), created, source, review }))
}

export async function readMemories(account: string) {
  return parseMemories(await get(prefixFor(account) + "memories", chatStore), getSession()?.apiKey)
}
