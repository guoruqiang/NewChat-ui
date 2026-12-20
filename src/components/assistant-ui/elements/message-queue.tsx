import { useAui, useAuiState } from "@assistant-ui/react"
import { ArrowUpIcon, XIcon } from "lucide-react"
import { useT } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { activeTask } from "@/runtime/tasks/active"
import type { TaskState } from "@/runtime/tasks/state"
import { useContextCheck } from "@/components/layout/use-context-check"
import { cn } from "@/lib/utils"
import { field, ghostButton, mono } from "./surfaces"

export default function MessageQueue({ task, disabled }: { task: TaskState; disabled: boolean }) {
  const t = useT()
  const aui = useAui()
  const queue = useAuiState(s => s.composer.queue)
  const text = useAuiState(s => s.composer.text)
  const attachments = useAuiState(s => s.composer.attachments.length)
  const canSend = useAuiState(s => s.composer.canSend && s.thread.capabilities.queue)
  const enqueue = useContextCheck("queue")
  const supplement = () => {
    if (activeTask(task.id, getSession())?.interaction.supplement(text)) {
      aui.composer.setText("")
      document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
    }
  }
  if (!text.trim() && !attachments && !queue.length) return null
  return <div data-slot="message-queue" className="flex min-w-0 flex-col gap-1 px-2 pt-1">
    {!!queue.length && <>
      <span className={cn(mono, "text-muted-foreground")}>{t("待发送 · {n}", { n: queue.length })}</span>
      <ul className="flex max-h-32 flex-col gap-1 overflow-auto">
        {queue.map((item, index) => {
          const label = item.parts.map(p => p.type === "text" ? p.text : p.filename).join(" ") || t("下一问")
          const controls = aui.composer.queueItem({ id: item.id })
          return <li key={item.id} className={cn(field, "flex items-center gap-2.5 rounded-2xl py-1 pr-2 pl-3")}>
            <span className={cn(mono, "text-muted-foreground w-3 shrink-0 tabular-nums")}>{index + 1}</span>
            <span className="text-foreground/60 min-w-0 flex-1 truncate text-[13.5px]">{label}</span>
            {index > 0 && <button type="button" aria-label={t("提前“{text}”", { text: label })}
              onClick={() => controls.move({ lane: "queue", insertBefore: queue[index - 1].id })}
              className={cn(ghostButton, "size-8 shrink-0")}><ArrowUpIcon className="size-3.5" /></button>}
            <button type="button" aria-label={t("移除“{text}”", { text: label })} onClick={() => controls.remove()}
              className={cn(ghostButton, "size-8 shrink-0")}><XIcon className="size-3.5" /></button>
          </li>
        })}
      </ul>
    </>}
    {(!!text.trim() || !!attachments) && <div className="flex flex-wrap gap-1 text-xs">
      {!task.finalRound && <button type="button" className="hover:bg-muted rounded-full border px-3 py-2 disabled:opacity-50"
        disabled={!text.trim() || text.length > 4000 || !!attachments} onClick={supplement}>{t("补充当前任务")}</button>}
      <button type="button" className="hover:bg-muted rounded-full border px-3 py-2 disabled:opacity-50"
        disabled={disabled || !canSend} onClick={enqueue}>{t("排队作为下一问")}</button>
      {task.finalRound ? <p>{t("任务汇总中，请排队发送下一问。")}</p>
        : (!!attachments || text.length > 4000) && <p>{t("补充内容限 4000 个字符，附件请排队发送。")}</p>}
    </div>}
  </div>
}
