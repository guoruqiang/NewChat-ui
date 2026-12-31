import { useContext, useState } from "react"
import { useAui, useAuiState, type QueueItemState } from "@assistant-ui/react"
import { ArrowUpIcon, XIcon } from "lucide-react"
import { useT } from "@/i18n"
import { countCharacters } from "@/features/attachments/limits"
import type { Memory } from "@/lib/memories"
import type { TaskState } from "@/runtime/tasks/state"
import { ConfirmContext, useCompactReader, useContextMemories } from "@/components/layout/use-context-check"
import { taskMode } from "@/lib/chat-options"
import { contextEstimate, latestCompact, queueDetails, queuedQuestions, quotedText } from "@/runtime/context"
import { cn } from "@/lib/utils"
import { field, ghostButton, mono } from "./surfaces"
import { TaskControls, taskLabel } from "./task-activity"

function QueueEntry({ item, index, memories }: { item: QueueItemState; index: number; memories: Memory[] }) {
  const t = useT()
  const aui = useAui()
  const queue = useAuiState(s => s.composer.queue)
  const notify = useContext(ConfirmContext)
  const reader = useCompactReader()
  const [editing, setEditing] = useState<string>()
  const controls = aui.composer.queueItem({ id: item.id })
  const text = item.parts.map(p => p.type === "text" ? p.text : "").join("")
  const details = queueDetails.get(item)
  const label = text || details?.question.attachments?.map(file => file.name).join(" ") || t("下一问")
  function save() {
    if (!details || editing === undefined) return
    const { thread, runConfig } = details
    const question = { ...details.question, content: [{ type: "text" as const, text: editing }] }
    const send = () => {
      const current = thread.composer.getState().queue
      const position = current.indexOf(item)
      if (position < 0 || !thread.getState().isRunning) return
      controls.remove()
      // append 不改动主草稿。正在派发上一问时，新项也要明确移回 queue 通道。
      const { content, metadata, attachments } = question
      thread.append({ content, metadata, attachments, runConfig })
      const next = thread.composer.getState().queue.find(entry => !current.includes(entry))!
      queueDetails.set(next, { ...details, question })
      thread.composer.moveQueueItem(next.id, { lane: "queue", insertBefore: current[position + 1]?.id ?? null })
    }
    const history = [...thread.getState().messages, ...queuedQuestions(queue)]
    const start = history.indexOf(details.question)
    history[start] = question
    // 改长前项也可能使后面的提问超限，沿用各自入队时的设置，只提示一次。
    const longer = countCharacters(quotedText(editing)) > countCharacters(quotedText(text))
    for (const entry of queue.slice(index)) {
      if (entry !== item && !longer) break
      const snapshot = queueDetails.get(entry)
      if (!snapshot) continue
      const { settings, project, limit } = snapshot
      const end = entry === item ? start : history.indexOf(snapshot.question)
      if (settings.contextCount && end - start >= settings.contextCount) continue
      const { count, rest } = contextEstimate(history.slice(0, end + 1), limit, settings, project,
        taskMode(snapshot.runConfig.custom?.mode), memories, { compact: latestCompact(history, reader), reader })
      if (rest > limit) return notify({ count, limit, send })
    }
    send()
  }
  return <li className={cn(field, "flex items-center gap-2.5 rounded-2xl py-1 pr-2 pl-3")}>
    <span className={cn(mono, "text-muted-foreground w-3 shrink-0 tabular-nums")}>{index + 1}</span>
    {editing === undefined ? <>
      <button type="button" aria-label={t("编辑“{text}”", { text: label })} disabled={!details}
        className="text-foreground/60 min-w-0 flex-1 truncate text-start text-[13.5px] hover:underline"
        onClick={() => setEditing(text)}>{label}</button>
      {index > 0 && <button type="button" aria-label={t("提前“{text}”", { text: label })}
        onClick={() => controls.move({ lane: "queue", insertBefore: queue[index - 1].id })}
        className={cn(ghostButton, "size-8 shrink-0")}><ArrowUpIcon className="size-3.5" /></button>}
      <button type="button" aria-label={t("移除“{text}”", { text: label })} onClick={() => controls.remove()}
        className={cn(ghostButton, "size-8 shrink-0")}><XIcon className="size-3.5" /></button>
    </> : <>
      <textarea autoFocus aria-label={t("编辑排队消息")} rows={2} value={editing}
        className="min-w-0 flex-1 resize-none text-sm" onChange={event => setEditing(event.target.value)} />
      <button type="button" className="text-xs" onClick={() => setEditing(undefined)}>{t("取消")}</button>
      <button type="button" className="bg-primary text-primary-foreground rounded-full px-3 py-2 text-xs disabled:opacity-50"
        disabled={!editing.trim() && !details?.question.attachments?.length} onClick={save}>{t("保存")}</button>
    </>}
  </li>
}

export default function MessageQueue({ task, disabled, primary }: {
  task?: TaskState; disabled: boolean; primary: "supplement" | "queue"
}) {
  const t = useT()
  const queue = useAuiState(s => s.composer.queue)
  const { text, attachments, quote, canSend, runConfig } = useAuiState(s => s.composer)
  const research = runConfig.custom?.preset === "research"
  const canQueue = useAuiState(s => s.thread.capabilities.queue)
  const memories = useContextMemories()
  const queueOnly = !!attachments.length || quotedText(text, quote).length > 4000
  const action = "rounded-full border px-3 py-2 disabled:opacity-50"
  const active = "bg-primary text-primary-foreground"
  return <div data-slot="message-queue" className="flex min-w-0 flex-col gap-1 px-2 pt-1">
    {task && <div role="group" aria-label={t("任务进度")} className="flex items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate">{taskLabel(task)}</span>
      <TaskControls task={task} compact />
    </div>}
    {!!queue.length && <>
      <span className={cn(mono, "text-muted-foreground")}>{t("待发送 · {n}", { n: queue.length })}</span>
      <ul className="flex max-h-32 flex-col gap-1 overflow-auto">
        {queue.map((item, index) => <QueueEntry key={item.id} item={item} index={index} memories={memories} />)}
      </ul>
    </>}
    {task && !task.ended && (!!text.trim() || !!attachments.length) && <div className="flex flex-wrap gap-1 text-xs">
      {!task.finalRound && !research && <button type="submit" name="supplement"
        className={cn(action, primary === "supplement" ? active : "hover:bg-muted")}
        disabled={!text.trim() || queueOnly}>{t("补充当前任务")}</button>}
      <button type="submit" name="queue" className={cn(action, primary === "queue" || task.finalRound || research ? active : "hover:bg-muted")}
        disabled={disabled || !canSend || !canQueue}>{t("排队作为下一问")}</button>
      {task.finalRound ? <p>{t("任务汇总中，请排队发送下一问。")}</p>
        : queueOnly && <p>{t("补充内容限 4000 个字符，附件请排队发送。")}</p>}
    </div>}
  </div>
}
