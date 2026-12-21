import { createContext, useContext, type RefObject } from "react"
import type { useBalance } from "@/features/account/use-balance"

export const categories = {
  general: "通用", account: "账户", models: "模型", chat: "对话", assistants: "助手",
  personalization: "个性化", usage: "用量", schedule: "定时检查", data: "数据", about: "关于",
} as const
export type SettingsCategory = keyof typeof categories
export type SettingsRequest = {
  category: SettingsCategory
  customPrompt?: boolean
  finalFocus: RefObject<HTMLButtonElement | null>
}

export const SettingsContext = createContext<{
  balance: ReturnType<typeof useBalance>
  open: (request: SettingsRequest) => void
} | null>(null)

export function useSettings() {
  return useContext(SettingsContext)
}
