import { createContext, useContext, type RefObject } from "react"
import type { useBalance } from "@/features/account/use-balance"

export type SettingsCategory = "general" | "account" | "models" | "chat" | "assistants" | "data" | "about"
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
