import { authStore } from "@/features/auth/auth-store"

export function getAccountId() {
  return authStore.getSession()?.accountId
}

export function getSession() {
  return authStore.getSession()
}

export function signOut(clearLocalData: boolean) {
  return authStore.signOut({ clearLocalData })
}
