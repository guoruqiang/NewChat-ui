import { useId, useState } from "react"
import { useT } from "@/i18n"
import { activeTask } from "@/runtime/tasks/active"
import { getSession } from "@/lib/api/session"
import type { Decision } from "@/runtime/tasks/interaction"
import { cn } from "@/lib/utils"
import { field, ghostButton, inkButton, paper } from "./surfaces"
import { useReceiptFocus } from "./receipt-focus"

export function ApprovalCard({ taskId, question }: { taskId: string; question: Decision }) {
  const t = useT()
  const titleId = useId()
  const { receiptRef, focusHandlers } = useReceiptFocus<HTMLDivElement>()
  const [text, setText] = useState("")
  const [done, setDone] = useState(false)
  const reply = (approved: boolean, value = text) => {
    if (!activeTask(taskId, getSession())?.interaction.answer(question.id, approved, value)) return
    setDone(true)
    document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus({ preventScroll: true })
  }
  const free = question.scope === "question"
  return <div {...focusHandlers} ref={receiptRef} tabIndex={-1} role="group" aria-labelledby={titleId} data-slot="approval-card"
    className={cn(paper, "flex w-full max-w-sm flex-col gap-3.5 rounded-[20px] p-4 wrap-anywhere")}>
    <p id={titleId} className="text-[13.5px] font-medium">{question.question}</p>
    {!!question.options.length && <div className="flex flex-wrap gap-2">
      {question.options.map((item, i) => <button type="button" disabled={done} key={i}
        className={cn(field, "rounded-xl px-3 py-2 text-left text-sm")} onClick={() => reply(true, item)}>{item}</button>)}
    </div>}
    <textarea value={text} rows={2} maxLength={4000} onChange={e => setText(e.target.value)}
      placeholder={t("你的答复")} aria-label={t("你的答复")} className={cn(field, "resize-none rounded-xl px-3 py-2 text-sm")} />
    <div className="flex min-h-8 flex-wrap items-center justify-end gap-2">
      <button type="button" data-slot="approval-card-deny" disabled={done}
        onClick={() => reply(false)} className={cn(ghostButton, "h-9 px-3.5 text-xs font-medium")}>{t("拒绝")}</button>
      <button type="button" data-slot="approval-card-allow" disabled={done || free && !text.trim()}
        onClick={() => reply(true)} className={cn(inkButton, "h-9 rounded-full px-3.5 text-xs font-medium disabled:opacity-50")}>
        {t(free ? "提交答复" : "确认并继续")}
      </button>
    </div>
  </div>
}
