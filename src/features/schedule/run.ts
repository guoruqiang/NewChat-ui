import type { ThreadListRuntime } from "@assistant-ui/react"
import { getSession } from "@/lib/api/session"
import { ownsSavedKey } from "@/features/auth/auth-store"
import { featureEnabled, modelEffort, runMode } from "@/lib/chat-options"
import { modelCatalog } from "@/lib/model-catalog"
import { unfinishedIn } from "@/lib/recovery"
import { createChatStorage } from "@/lib/storage"
import { histories, nextTime, readSchedules, saveSchedules, threadLock, type Schedule } from "./runner"

export async function mountThread(threads: ThreadListRuntime, threadId: string) {
  const { mainThreadId, threadItems } = threads.getState()
  const item = Object.values(threadItems).find(t => t.remoteId === threadId)
  if (!item || item.custom?.locked) return
  const current = threads.getItemById(item.id)
  if (!current.getState().isMounted) {
    await threads.switchToThread(item.id, { unarchive: false })
    if (threads.getState().mainThreadId === item.id) await threads.switchToThread(mainThreadId, { unarchive: false })
    if (!current.getState().isMounted) return
  }
  const target = threads.getById(item.id)
  if (target.getState().isLoading) await new Promise<void>(resolve => {
    const stop = target.subscribe(() => {
      if (!target.getState().isLoading) { stop(); resolve() }
    })
  })
  return target
}

async function append(account: string, threads: ThreadListRuntime, scheduled: Schedule, manual: boolean, sent: () => void) {
  const session = getSession()
  if (session?.accountId !== account || !ownsSavedKey(session) || !featureEnabled("schedule")) return
  const storage = createChatStorage(account)
  if ((await storage.fetch(scheduled.threadId)).custom?.locked) return
  // 上一条回答还没取回或合并时顺延，否则新提问会接在不完整的内容后面。
  if (await unfinishedIn(session, scheduled.threadId)) return
  const thread = await mountThread(threads, scheduled.threadId)
  if (!thread || thread.getState().isRunning) return
  // 更新最后消息时间时会写回整个 custom，先同步其他标签改动的项目、模式和置顶等信息。
  const { threadId, metadata: { custom } } = thread.getState()
  const repo = await histories.get(threadId)?.load()
  const stored = await storage.fetch(scheduled.threadId)
  if (stored.custom?.locked || thread.getState().isRunning || session !== getSession()) return
  if (JSON.stringify(custom) !== JSON.stringify(stored.custom)) {
    await threads.getItemById(threadId).updateCustom(stored.custom)
  }
  if (await unfinishedIn(session, scheduled.threadId, thread.getState().messages.at(-1))) return
  if (!repo?.messages.length || session !== getSession() || !ownsSavedKey(session) || !featureEnabled("schedule")) return
  const { isRunning, metadata, messages } = thread.getState()
  if (isRunning || metadata.custom?.locked || !messages.length) return
  const list = readSchedules(account)
  const item = list.find(s => s.id === scheduled.id)
  if (!item || item.threadId !== scheduled.threadId || item.lastRun !== scheduled.lastRun ||
    !manual && (item.paused || nextTime(item) > Date.now())) return
  const model = modelCatalog(session).snapshot().models.find(m => m.id === item.model)
  const effort = modelEffort(model, item.effort)?.id ?? ""
  const mode = runMode(stored.custom?.mode, effort, model)
  // 同一回复编号可能从检查点更新为完整内容。手动选择的其他分支仍然保留。
  const head = repo.headId ?? repo.messages.at(-1)?.message.id
  const last = messages.at(-1)!
  const changed = last.id === head
    ? JSON.stringify(last.content) !== JSON.stringify(repo.messages.find(m => m.message.id === head)?.message.content)
    : !thread.export().messages.some(m => m.message.id === head)
  if (changed) thread.import(repo)
  item.lastRun = Date.now()
  saveSchedules(account, list)
  await new Promise<void>(resolve => {
    const off = thread.unstable_on("runEnd", () => { off(); resolve() })
    try {
      thread.append({ role: "user", content: [{ type: "text", text: item.prompt }],
        runConfig: { custom: { scheduled: item.id, model: item.model, mode, effort } } })
      sent()
    } catch (error) { off(); throw error }
  })
}

export function runCheck(account: string, threads: ThreadListRuntime, scheduled: Schedule, manual = false) {
  // 追加后可继续检查其他会话，但同一会话的锁要持有到本轮历史写完。
  const options = { ifAvailable: true }
  return new Promise<boolean>((resolve, reject) => {
    void navigator.locks.request("schedule:" + scheduled.id, options, lock => {
      if (lock) return navigator.locks.request(threadLock(scheduled.threadId), options, target => {
        if (target) return append(account, threads, scheduled, manual, () => resolve(true))
      })
    }).then(() => resolve(false), reject)
  })
}
