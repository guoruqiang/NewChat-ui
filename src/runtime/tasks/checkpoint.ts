import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import { onHistoryRemoval } from "@/lib/storage"
import { taskCallPart } from "./agent-tools"
import { saveProgress } from "./recovery"
import { childNotice, finishState, type TaskState } from "./state"
import type { Task } from "./engine"

export function interruptedContent(parts: readonly ThreadAssistantMessagePart[], current: TaskState) {
  const state = structuredClone(current)
  state.question = undefined
  state.uncertain = [...new Set([...(state.uncertain ?? []), ...state.calls.filter(c => !c.ended && c.name !== "request_user_input").map(c => c.name)])]
  if (state.inFlight) state.uncertain.push("model")
  state.inFlight = 0
  if (!state.ended) {
    for (const a of state.agents) {
      if (a.ended) continue
      a.ended = Date.now()
      a.phase = "interrupted"
      a.error = childNotice
      for (const c of a.calls) if (!c.ended) {
        c.phase = "interrupted"
        c.ended = a.ended
        c.output = "调用结果待核对。"
      }
    }
    finishState(state, "interrupted", "调用结果待核对。")
  }
  return [
    { type: "data" as const, name: "task", data: state },
    ...state.calls.map(call => taskCallPart(call, state.agents)),
    ...parts.filter(p => p.type !== "tool-call" && !(p.type === "data" && (p.name === "task" || p.name === "searching"))),
  ]
}

// 单写队列，连续分片合并为最新一份。独立事务只替换对应助手消息，保留分支、附件与扫描页引用。
export class Checkpoint {
  private readonly task: Task
  private readonly remove: () => void
  private timer?: ReturnType<typeof setTimeout>
  private writing?: Promise<void>
  private dirty = false
  private closed = false
  private stored = false
  private delay = 350
  private lastEvent = -1
  private imageRequests = 0
  private lastAgents = ""
  private readonly flush = () => this.save()

  constructor(task: Task) {
    this.task = task
    const { account, threadId } = task.state
    this.remove = onHistoryRemoval(account, threadId, () => { this.closed = true; task.stop() })
    window.addEventListener("pagehide", this.flush)
    document.addEventListener("visibilitychange", this.flush)
    document.addEventListener("freeze", this.flush)
  }

  update() {
    const state = this.task.state
    const agents = state.agents.map(a => a.phase + a.calls.filter(c => c.ended).length).join()
    const requests = state.imageBudget?.requests ?? 0
    if (this.lastEvent !== state.events.length || this.lastAgents !== agents || this.imageRequests !== requests) {
      this.imageRequests = requests
      this.lastEvent = state.events.length
      this.lastAgents = agents
      this.save()
    } else if (!this.timer) this.timer = setTimeout(this.flush, this.delay)
  }

  private save() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed || !this.task.state.scope) return
    this.dirty = true
    if (!this.writing) this.writing = this.write().finally(() => {
      this.writing = undefined
      if (this.dirty) this.save()
    })
  }

  private async write() {
    while (!this.closed && this.dirty) {
      this.dirty = false
      const state = this.task.state
      const snapshot = this.task.snapshot()
      const content = interruptedContent(snapshot.content ?? [], state)
      const status = state.phase === "completed" ? { type: "complete", reason: "stop" } :
        { type: "incomplete", reason: state.phase === "cancelled" ? "cancelled" : "other" }
      try {
        const saved = await saveProgress(state, {
          id: state.messageId, role: "assistant", createdAt: new Date(state.started),
          content, status, metadata: snapshot.metadata ?? { custom: {} },
        })
        this.stored ||= saved
        // 首问的用户消息和第一轮模型请求并行启动，等历史适配器写完父消息。
        if (!saved && !state.ended && !this.timer && !this.closed) this.timer = setTimeout(this.flush, 200)
      } catch {
        this.task.warnStorage()
      }
    }
  }

  // 每轮提交前等上一轮的工具结果写完，取回时才能接着往下合并。首问要等历史先写入提问，最多等几秒。
  async settle() {
    for (let i = 0; i < 20 && !this.closed; i++) {
      this.save()
      while (this.writing) await this.writing
      if (this.stored || this.task.state.storageFailed) return
      await new Promise(resolve => setTimeout(resolve, 150))
    }
  }

  // 后端已接收，那里有完整内容。正文放慢写入，工具、审批、预算变化和画好的图片仍立即写入。
  relax() { this.delay = 5000 }

  /** 下次更新立即写入。 */
  hurry() { this.lastEvent = -1 }

  async finish() {
    this.save()
    while (this.writing) await this.writing
    this.closed = true
    this.remove()
    clearTimeout(this.timer)
    window.removeEventListener("pagehide", this.flush)
    document.removeEventListener("visibilitychange", this.flush)
    document.removeEventListener("freeze", this.flush)
  }
}
