import type { ThreadMessage, ThreadSuggestion } from "@assistant-ui/react"

// 用户点了才生成的追问建议，只留在本页。以这条回答的 metadata 为键，
// 重新生成或切换版本后是另一条回答，较晚返回的结果不会显示到那里。
type Metadata = ThreadMessage["metadata"]
const asked = new WeakMap<Metadata, "pending" | readonly ThreadSuggestion[]>()
const listeners = new Set<() => void>()
export function subscribeAsked(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const askedFor = (metadata: Metadata) => asked.get(metadata)

/** 正在生成时重复点击不会再次请求。 */
export async function askFollowUps(metadata: Metadata, load: () => Promise<readonly ThreadSuggestion[]>) {
  if (asked.get(metadata) === "pending") return
  const set = (value: "pending" | readonly ThreadSuggestion[]) => {
    asked.set(metadata, value)
    listeners.forEach(fn => fn())
  }
  set("pending")
  set(await load().catch(() => []))
}
