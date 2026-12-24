import type { ThreadAssistantMessage, ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { promisifyRequest } from "idb-keyval"
import { imageRefs } from "@/runtime/image-refs"
import { partFor, type TaskState } from "@/runtime/tasks/state"
import { picturePart } from "./image-data"
import type { ImageJob } from "./image-jobs"
import { withReplyDraft } from "./reply-drafts"
import { chatStore, messageChanges, prefixFor, replyDraftKey, type ReplyDraftRecord } from "./storage"

type Repo = { headId?: string; messages: { parentId: string | null; message: ThreadMessage }[] }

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

// 只修改与原问题相连的回答。保持其他分支和原来的 head，避免用户切换分支后被抢回。
function attach(repo: Repo, job: ImageJob) {
  const byId = new Map(repo.messages.map(item => [item.message.id, item]))
  if (byId.get(job.parentId)?.message.role !== "user") return false
  const existing = byId.get(job.messageId)
  if (existing && (existing.parentId !== job.parentId || existing.message.role !== "assistant")) return false
  const message: ThreadAssistantMessage = existing?.message as ThreadAssistantMessage ?? {
    id: job.messageId, role: "assistant", createdAt: new Date(job.created), metadata: { custom: {} },
    status: { type: "complete", reason: "stop" }, content: [],
  }
  const content = [...message.content]
  const present = content.some(p => p.type === "image" && p.providerMetadata?.newchat?.job === job.id)
  if (!present && job.image) content.push(picturePart(job.image, job.meta))
  if (!present && job.activity) content.push({ type: "data", name: "activity", data: job.activity })
  if (job.callId) {
    let label: string | undefined
    if (job.image) {
      const branch: ThreadMessage[] = []
      let parent: string | null = job.parentId
      while (parent && branch.length < byId.size) {
        const entry = byId.get(parent)
        if (!entry) break
        branch.unshift(entry.message)
        parent = entry.parentId
      }
      label = imageRefs(branch, content).find(ref => ref.meta?.job === job.id)?.id
    }
    completeCall(content, job, label)
  }
  const custom = { ...message.metadata.custom }
  const draft = !!custom.replyDraft
  delete custom.replyDraft
  const updated = { ...message, content, metadata: { ...message.metadata, custom },
    status: draft ? { type: "complete" as const, reason: "stop" as const } : message.status }
  if (existing) existing.message = updated
  else repo.messages.push({ parentId: job.parentId, message: updated })
  if (repo.headId === job.parentId) repo.headId = job.messageId
  return true
}

export async function mergeImage(account: string, job: ImageJob) {
  const prefix = prefixFor(account)
  const key = prefix + "messages:" + job.threadId
  const draftKey = replyDraftKey(account, job.threadId)
  const saved = await chatStore("readwrite", async store => {
    const done = promisifyRequest(store.transaction)
    const raw = await promisifyRequest<string | undefined>(store.get(key))
    const draft = await promisifyRequest<ReplyDraftRecord | undefined>(store.get(draftKey))
    const own = draft?.message.id === job.messageId
    const source = own ? withReplyDraft(raw, draft) : raw
    if (!source) return false
    const repo: Repo = JSON.parse(source)
    if (!attach(repo, job)) return false
    store.put(JSON.stringify(repo), key)
    if (own) store.delete(draftKey)
    store.delete(prefix + "relay:" + job.threadId + ":" + job.id)
    await done
    return true
  })
  if (saved) messageChanges.dispatchEvent(new CustomEvent(account, { detail: job.threadId }))
  return saved
}
