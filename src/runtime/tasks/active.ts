import type { Task } from "./engine"
import type { Session } from "@/lib/types"

const live = new Map<string, Task>()
export function register(task: Task) {
  live.set(task.state.id, task)
  return () => { live.delete(task.state.id) }
}

// 同一页面可能挂载多个会话。只有当前密钥绑定的这次运行能接收控制操作。
export function activeTask(id: string, session: Session | null) {
  const task = live.get(id)
  if (task && task.input.session === session && !task.state.ended && !task.signal.aborted) return task
}

// 离开期间的结果都已取回、可以直接接着做的任务。每个任务在本页只自动接续一次。
const ready = new Map<string, number>()
const continued = new Set<string>()
export function offerContinue(id: string) {
  if (!continued.has(id)) ready.set(id, Date.now())
}
export const offeredAt = (id: string) => ready.get(id) ?? 0
export const canContinue = (id: string) => ready.has(id)
export function takeContinue(id: string) {
  continued.add(id)
  return ready.delete(id)
}
