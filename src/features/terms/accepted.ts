import { useSyncExternalStore } from "react"
import { site } from "@/config/site"

/** 协议有重要变更时加一，用户会再确认一次。 */
export const termsVersion = "1"
export const termsKey = "new-api-chat:terms"

const listeners = new Set<() => void>()
// 本机不能写入时，只在当前页面有效。
let current: string | undefined

// 部署方换成自己的协议后，用户要按新的链接重新确认。
const wanted = () => site.termsUrl || termsVersion

function accepted() {
  if (current === wanted()) return true
  try { return localStorage.getItem(termsKey) === wanted() } catch { return false }
}

export function acceptTerms() {
  try { localStorage.setItem(termsKey, wanted()) } catch { current = wanted() }
  listeners.forEach(listener => listener())
}

// 在一个标签页同意后，其他标签页一起放行。
function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener("storage", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", listener)
  }
}

export const useTermsAccepted = () => useSyncExternalStore(subscribe, accepted)
