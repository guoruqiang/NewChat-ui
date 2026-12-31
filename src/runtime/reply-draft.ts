import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import { historyErrors, onHistoryRemoval, saveReplyDraft, type ReplyDraftRecord } from "@/lib/storage"

export type DraftTarget = { account: string; threadId: string; parentId: string; messageId: string }

// 生成中、绘图中和搜索中的状态只在运行时有意义，不写进历史。
const transient = new Set(["drawing", "searching", "compacting"])
export const draftNotice = "回复未完成，已保留收到的内容。"
export const lasting = (content: readonly ThreadAssistantMessagePart[]) =>
  content.filter(part => !(part.type === "data" && transient.has(part.name)))
/** 存档按断线处理，重新打开后显示已收到的内容和重试入口。 */
export const interruptedReply = (custom?: Record<string, unknown>) => ({
  status: { type: "incomplete", reason: "error", error: { code: "network", message: draftNotice } },
  metadata: { custom: { ...custom, replyDraft: true } },
})

// assistant-ui 只在一轮结束时写入历史。手机切到后台后页面可能被冻结或回收，已收到的内容随内存一起丢失。
// 生成中把这条回答单独写入本机：前台节流，后台每收到一段立即写入，页面隐藏、关闭或冻结时也立即写入。
// 读取会话时补上尚未写入的回答。正常结束后运行时用同一编号写入最终结果，再删除存档。
export class ReplyDraft {
  private record?: ReplyDraftRecord
  private timer?: ReturnType<typeof setTimeout>
  private writing?: Promise<void>
  private dirty = false
  private closed = false
  private readonly createdAt = new Date()
  private readonly remove: () => void
  private readonly target: DraftTarget
  private delay: number
  private relaxed = false
  private readonly flush = () => this.save()

  constructor(target: DraftTarget, delay = 300) {
    this.target = target
    this.delay = delay
    this.remove = onHistoryRemoval(target.account, target.threadId, () => this.stop())
    window.addEventListener("pagehide", this.flush)
    document.addEventListener("visibilitychange", this.flush)
    document.addEventListener("freeze", this.flush)
  }

  // 后端已接收，那里有完整内容。本机存档只在后端过期后兜底，不必逐段写入。
  relax() {
    this.relaxed = true
    this.delay = 5000
  }

  update(content: readonly ThreadAssistantMessagePart[], custom: Record<string, unknown>) {
    if (this.closed) return
    const kept = lasting(content)
    if (!kept.length) return
    this.record = { parentId: this.target.parentId, message: {
      id: this.target.messageId, role: "assistant", createdAt: this.createdAt, content: kept, ...interruptedReply(custom),
    } }
    // 后台的定时器可能被推迟或暂停，收到内容时直接写入。
    if (document.visibilityState === "hidden" && !this.relaxed) this.save()
    else if (!this.timer) this.timer = setTimeout(this.flush, this.delay)
  }

  private save() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed || !this.record) return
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
        await saveReplyDraft(this.target.account, this.target.threadId, this.record!)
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

  // 运行结束时停止存档，等待最后一次写完。存档留在本机，运行时随后写入同一编号的最终结果，
  // 下次读取会话时发现已写入就删除存档。提前删除的话，页面恰好在两次写入之间关闭会两边都没有。
  async close() {
    this.stop()
    while (this.writing) await this.writing
  }
}
