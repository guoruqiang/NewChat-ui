import type { ThreadAssistantMessage, ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { promisifyRequest } from "idb-keyval"
import { imageRefs } from "@/runtime/image-refs"
import { interruptedReply } from "@/runtime/reply-draft"
import { partFor, type TaskState } from "@/runtime/tasks/state"
import { picturePart } from "./image-data"
import type { ImageJob } from "./image-jobs"
import { mergeMessage, type Repo } from "./merge-history"
import { replyKey, type ReplyJob } from "./reply-jobs"
import { prefixFor } from "./storage"

function completeCall(content: ThreadAssistantMessagePart[], job: ImageJob, label?: string) {
  const part = content.find(p => p.type === "data" && p.name === "task")
  if (part?.type !== "data" || !job.callId) return
  const state = part.data as TaskState
  if (state.readOnly || state.threadId !== job.threadId || state.messageId !== job.messageId) return
  const call = state.calls.find(c => c.id === job.callId)
  if (!call) return
  const indexInBatch = job.index ?? 0
  const done = call.images?.[indexInBatch]
  if (done && call.phase === "completed") return
  if (label) {
    if (state.imageBudget && !done) {
      state.imageBudget.images++
      if (call.name !== "edit_image") state.imageBudget.created++
      state.imageBudget.requests = Math.max(state.imageBudget.requests, state.imageBudget.images)
    }
    const saved = call.images ??= {}
    saved[indexInBatch] = label
  } else if (job.batchSize && job.activity) {
    const errors = call.imageErrors ??= {}
    errors[indexInBatch] = job.activity.slice(0, 160)
  }
  // 检查点可能已含成功图片，刷新时只剩失败项。保留成功编号，禁止恢复时重新提交整批。
  if (!call.images || !Object.keys(call.images).length) return
  call.phase = "completed"
  call.ended = Date.now()
  if (job.batchSize) {
    call.output = Array.from({ length: job.batchSize }, (_, i) => (i + 1) + ". " +
      (call.images?.[i] ?? call.imageErrors?.[i] ?? "未取回，请向用户确认后再试")).join("\n")
  } else call.output = "已生成 " + call.images[0]
  if (!state.calls.some(c => c.name === call.name && (c.phase === "interrupted" || c.phase === "running"))) {
    state.uncertain = state.uncertain?.filter(name => name !== call.name)
  }
  const index = content.findIndex(p => p.type === "tool-call" && p.toolCallId === call.id)
  if (index >= 0) content[index] = partFor(call)
  if (!state.events.some(e => e.kind === "result" && e.callId === call.id)) {
    state.events.push({ kind: "result", callId: call.id, at: call.ended })
  }
}

// 图片编号按所在分支从头数起。
function labelOf(repo: Repo, job: ImageJob, content: readonly ThreadAssistantMessagePart[]) {
  const byId = new Map(repo.messages.map(item => [item.message.id, item]))
  const branch: ThreadMessage[] = []
  let parent: string | null = job.parentId
  while (parent && branch.length < byId.size) {
    const entry = byId.get(parent)
    if (!entry) break
    branch.unshift(entry.message)
    parent = entry.parentId
  }
  return imageRefs(branch, content).find(ref => ref.meta?.job === job.id)?.id
}

export async function mergeImage(account: string, job: ImageJob) {
  return mergeMessage(account, job, async (existing, { store, repo }) => {
    // 普通聊天的文字还没取回时只放图片，状态和存档标记留给文字合并时决定。
    const reply = await promisifyRequest<ReplyJob | undefined>(store.get(replyKey(account, job)))
    const waiting = reply && !reply.task ? reply : undefined
    const message: ThreadAssistantMessage = existing ?? {
      id: job.messageId, role: "assistant", createdAt: new Date(job.created), content: [],
      ...waiting ? interruptedReply(waiting.custom) : { metadata: { custom: {} }, status: { type: "complete", reason: "stop" } },
    } as unknown as ThreadAssistantMessage
    const content = [...message.content]
    if (!content.some(p => p.type === "image" && p.providerMetadata?.newchat?.job === job.id)) {
      if (job.image) content.push(picturePart(job.image, job.meta))
      if (job.activity) content.push({ type: "data", name: "activity", data: job.activity })
    }
    if (job.callId) completeCall(content, job, job.image ? labelOf(repo, job, content) : undefined)
    store.delete(prefixFor(account) + "relay:" + job.threadId + ":" + job.id)
    if (waiting) return { ...message, content }
    const { replyDraft, ...custom } = message.metadata.custom
    return { ...message, content, metadata: { ...message.metadata, custom },
      status: replyDraft ? { type: "complete", reason: "stop" } : message.status }
  })
}
