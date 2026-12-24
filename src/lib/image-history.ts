import type { ThreadAssistantMessage, ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { promisifyRequest } from "idb-keyval"
import { imageRefs } from "@/runtime/image-refs"
import { partFor, type TaskState } from "@/runtime/tasks/state"
import { picturePart } from "./image-data"
import type { ImageJob } from "./image-jobs"
import { withReplyDraft } from "./reply-drafts"
import { chatStore, messageChanges, prefixFor, replyDraftKey, type ReplyDraftRecord } from "./storage"

type Repo = { headId?: string; messages: { parentId: string | null; message: ThreadMessage }[] }

function completeCall(content: ThreadAssistantMessagePart[], job: ImageJob, number: number) {
  const part = content.find(p => p.type === "data" && p.name === "task")
  if (part?.type !== "data" || !job.callId || !job.image) return
  const state = part.data as TaskState
  if (state.readOnly || state.threadId !== job.threadId || state.messageId !== job.messageId) return
  const call = state.calls.find(c => c.id === job.callId)
  if (!call) return
  const done = call.images?.[job.index ?? 0]
  if (state.imageBudget && !done) {
    state.imageBudget.images++
    if (call.name !== "edit_image") state.imageBudget.created++
    state.imageBudget.requests = Math.max(state.imageBudget.requests, state.imageBudget.images)
  }
  call.phase = "completed"
  call.ended = Date.now()
  const label = "img" + number
  if (job.batchSize && job.index !== undefined) {
    const saved = call.images ??= {}
    saved[job.index] = label
    call.output = Array.from({ length: job.batchSize }, (_, i) => (i + 1) + ". " + (saved[i] ?? "未取回，请向用户确认后再试")).join("\n")
  } else call.output = "已生成 " + label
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
  if (!present) {
    if (job.image) {
      content.push(picturePart(job.image, job.meta))
      const branch: ThreadMessage[] = []
      let parent: string | null = job.parentId
      while (parent && branch.length < byId.size) {
        const entry = byId.get(parent)
        if (!entry) break
        branch.unshift(entry.message)
        parent = entry.parentId
      }
      completeCall(content, job, imageRefs(branch, content).length)
    }
    if (job.activity) content.push({ type: "data", name: "activity", data: job.activity })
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
