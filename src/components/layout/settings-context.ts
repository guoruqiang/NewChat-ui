import { createContext, useContext, type RefObject } from "react"
import type { useBalance } from "@/features/account/use-balance"

export type SettingsCategory = "通用" | "账户" | "模型" | "对话" | "助手" | "数据" | "关于"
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
