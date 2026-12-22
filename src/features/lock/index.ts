import type { ThreadListRuntime } from "@assistant-ui/react"
import { createContext, useSyncExternalStore } from "react"
import { getAccountId } from "@/lib/api/session"
import { prefixFor } from "@/lib/storage"

export const UnlockContext = createContext<(id: string) => void>(() => {})
export const pinKey = (account: string) => prefixFor(account) + "lock"

const changes = new EventTarget()
let unlocked = ""
function subscribe(change: () => void) {
  changes.addEventListener("change", change)
  return () => changes.removeEventListener("change", change)
}

export function useUnlocked() {
  return useSyncExternalStore(subscribe, () => unlocked === getAccountId())
}

export function lockNow() {
  unlocked = ""
  changes.dispatchEvent(new Event("change"))
}

// 使用运行时的写入完成信号，同一批只通知一次，部分失败也同步已保存的变化。
export async function setThreadLocks(threads: ThreadListRuntime, ids: string[], locked: boolean) {
  const account = getAccountId()!
  const changed = new Set<string>()
  try {
    for (const id of ids) {
      const item = threads.getItemById(id)
      const { remoteId, custom } = item.getState()
      if (!remoteId || !!custom?.locked === locked) continue
      const next = { ...custom }
      if (locked) next.locked = true
      else delete next.locked
      await item.updateCustom(next)
      changed.add(remoteId)
    }
  } finally {
    if (changed.size && typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(pinKey(account))
      channel.postMessage({ changed, locked })
      channel.close()
    }
  }
}

export function watchLock(account: string) {
  let hidden: number | undefined
  let timer: number | undefined
  function visibility() {
    if (document.visibilityState === "hidden") {
      hidden = Date.now()
      timer = window.setTimeout(lockNow, 300_000)
    } else {
      window.clearTimeout(timer)
      if (hidden && Date.now() - hidden >= 300_000) lockNow()
      hidden = undefined
    }
  }
  function storage(event: StorageEvent) {
    if (event.key === pinKey(account) || event.key === null) lockNow()
  }
  window.addEventListener("storage", storage)
  document.addEventListener("visibilitychange", visibility)
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener("storage", storage)
    document.removeEventListener("visibilitychange", visibility)
    lockNow()
  }
}

const attempts = new Map<string, { errors: number; until: number }>()
export function cooldown(account: string) {
  return Math.max(0, (attempts.get(account)?.until ?? 0) - Date.now())
}

async function digest(pin: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"])
  const hash = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", iterations: 100_000, salt: Uint8Array.from(atob(salt), c => c.charCodeAt(0)),
  }, key, 256)
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
}

export async function setPin(account: string, pin: string) {
  if (!/^\d{4,8}$/.test(pin)) return false
  const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  const hash = await digest(pin, salt)
  if (localStorage.getItem(pinKey(account))) return false
  localStorage.setItem(pinKey(account), JSON.stringify({ salt, hash }))
  attempts.delete(account)
  lockNow()
  return true
}

export async function unlock(account: string, pin: string) {
  if (cooldown(account)) return false
  const saved = localStorage.getItem(pinKey(account))
  if (!saved) return false
  const { salt, hash } = JSON.parse(saved)
  if (typeof salt !== "string" || typeof hash !== "string") throw new Error("PIN")
  const match = hash === await digest(pin, salt)
  if (saved !== localStorage.getItem(pinKey(account)) || cooldown(account)) return false
  if (match) {
    attempts.delete(account)
    unlocked = account
    changes.dispatchEvent(new Event("change"))
  } else {
    const errors = (attempts.get(account)?.errors ?? 0) + 1
    attempts.set(account, errors === 5 ? { errors: 0, until: Date.now() + 30_000 } : { errors, until: 0 })
  }
  return match
}
