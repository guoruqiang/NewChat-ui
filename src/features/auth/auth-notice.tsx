import { useLanguage } from "@/i18n"
import { notice } from "@/i18n/notices"
import { useSyncExternalStore } from "react"
import { authStore, getAuthNotice } from "./auth-store"

export function AuthNotice() {
  useLanguage()
  const message = useSyncExternalStore(authStore.subscribe, getAuthNotice)
  return message ? <p role="alert" className="text-sm text-destructive">{notice(message)}</p> : null
}
