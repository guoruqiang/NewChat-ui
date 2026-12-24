import { useSyncExternalStore } from "react"

const listeners = new Set<() => void>()
const active = new Map<string, number>()

export function showCollection(id: string) {
  active.set(id, (active.get(id) ?? 0) + 1)
  listeners.forEach(fn => fn())
  return () => {
    const left = (active.get(id) ?? 1) - 1
    if (left) active.set(id, left)
    else active.delete(id)
    listeners.forEach(fn => fn())
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useCollecting(id: string) {
  return useSyncExternalStore(subscribe, () => active.has(id))
}
