import { useSyncExternalStore } from "react"
import { authStore, getAuthNotice } from "./auth-store"

export function AuthNotice() {
  const message = useSyncExternalStore(authStore.subscribe, getAuthNotice)
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null
}
