import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import { historyErrors, onHistoryRemoval } from "@/lib/storage"

export type DraftTarget = { account: string; threadId: string; parentId: string; messageId: string }

// 写入模块不进首屏。创建存档时请求仍在线，立即开始加载，断网后存档不受影响。
const loadSave = () => import("./tasks/recovery").then(module => module.saveProgress)

// 生成中、绘图中和搜索中的状态只在运行时有意义，不写进历史。
const transient = new Set(["drawing", "searching"])
export const draftNotice = "回复未完成，已保留收到的内容。"

// assistant-ui 只在一轮结束时写入历史。手机切到后台后页面可能被回收，已收到的内容随内存一起丢失。
// 生成过程中节流写入同一条回答，页面隐藏、关闭或冻结时立即写入。正常结束后由运行时用同一编号覆盖。
export class ReplyDraft {
  private message?: object
  private timer?: ReturnType<typeof setTimeout>
  private writing?: Promise<void>
  private dirty = false
  private closed = false
  private readonly createdAt = new Date()
  private readonly remove: () => void
  private readonly target: DraftTarget
  private readonly delay: number
  private readonly saver = loadSave()
  private readonly flush = () => this.save()

  constructor(target: DraftTarget, delay = 1000) {
    this.target = target
    this.delay = delay
    this.saver.catch(() => {})
    this.remove = onHistoryRemoval(target.account, target.threadId, () => this.stop())
    window.addEventListener("pagehide", this.flush)
    document.addEventListener("visibilitychange", this.flush)
    document.addEventListener("freeze", this.flush)
  }

  update(content: readonly ThreadAssistantMessagePart[], custom: Record<string, unknown>) {
    if (this.closed) return
    const kept = content.filter(part => !(part.type === "data" && transient.has(part.name)))
    if (!kept.length) return
    // 存档按断线处理，重新打开后显示已收到的内容和重试入口。
    this.message = {
      id: this.target.messageId, role: "assistant", createdAt: this.createdAt, content: kept,
      status: { type: "incomplete", reason: "error", error: { code: "network", message: draftNotice } },
      metadata: { custom },
    }
    if (!this.timer) this.timer = setTimeout(this.flush, this.delay)
  }

  private save() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed || !this.message) return
    this.dirty = true
    if (!this.writing) this.writing = this.write().finally(() => {
      this.writing = undefined
      if (this.dirty) this.save()
    })
  }

  private async write() {
    while (!this.closed && this.dirty) {
      this.dirty = false
      try {
        // 首问的提问可能还没写入历史，稍后再试。
        const saved = await (await this.saver)(this.target, this.message!)
        if (!saved && !this.closed && !this.timer) this.timer = setTimeout(this.flush, 200)
      } catch {
        historyErrors.dispatchEvent(new Event("error"))
      }
    }
  }

  private stop() {
    this.closed = true
    clearTimeout(this.timer)
    this.timer = undefined
    this.remove()
    window.removeEventListener("pagehide", this.flush)
    document.removeEventListener("visibilitychange", this.flush)
    document.removeEventListener("freeze", this.flush)
  }

  // 运行时随后用同一编号写入最终结果。先停止存档并等待写完，旧存档不会覆盖最终结果。
  async close() {
    this.stop()
    while (this.writing) await this.writing
  }
}
