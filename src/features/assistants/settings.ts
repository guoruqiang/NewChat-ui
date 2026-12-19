import { findAssistant } from "@/config/assistants"
import { getAccountId } from "@/lib/api/session"
import type { ChatSettings } from "@/lib/types"

function storageKey(accountId: string) {
  return `new-api-chat:${accountId}:settings`
}

function normalize(data: unknown): ChatSettings {
  if (!data || typeof data !== "object") return {}
  const { assistantId, systemPrompt, temperature, contextCount } = data as ChatSettings
  const settings: ChatSettings = {}
  if (findAssistant(assistantId)) {
    settings.assistantId = assistantId
  } else if ((!assistantId || assistantId === "custom")
    && typeof systemPrompt === "string" && systemPrompt.trim()) {
    settings.assistantId = "custom"
    settings.systemPrompt = systemPrompt
  }
  if (typeof temperature === "number" && temperature >= 0 && temperature <= 2) {
    settings.temperature = temperature
  }
  if (typeof contextCount === "number" && Number.isSafeInteger(contextCount) && contextCount >= 1) {
    settings.contextCount = contextCount
  }
  return settings
}

export function getChatSettings(): ChatSettings {
  const accountId = getAccountId()
  if (!accountId) return {}
  try {
    const raw = localStorage.getItem(storageKey(accountId))
    const settings = normalize(raw ? JSON.parse(raw) : {})
    // 内置助手只保存编号，使用当前版本的提示词。
    const assistant = findAssistant(settings.assistantId)
    if (assistant) settings.systemPrompt = assistant.systemPrompt
    return settings
  } catch {
    return {}
  }
}

export function saveChatSettings(accountId: string, next: ChatSettings): boolean {
  if (accountId !== getAccountId()) return false
  try {
    const settings = normalize(next)
    if (Object.keys(settings).length) {
      localStorage.setItem(storageKey(accountId), JSON.stringify(settings))
    } else {
      localStorage.removeItem(storageKey(accountId))
    }
    return true
  } catch {
    return false
  }
}
