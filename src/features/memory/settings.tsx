import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useT } from "@/i18n"
import type { Session } from "@/lib/types"
import { useMemories } from "@/lib/chat-options"
import { validText, type Memory } from "@/lib/memories"
import { redactCredentials } from "@/runtime/tasks/redact"
import { changeMemories } from "./store"

export default function Memories({ session }: { session: Session }) {
  const t = useT()
  const { list, failed } = useMemories(session.accountId)
  const [editing, edit] = useState<Memory>()
  const [error, fail] = useState(false)
  const [added, add] = useState("")
  const fresh = redactCredentials(added.trim(), session.apiKey)
  const text = editing && redactCredentials(editing.text.trim(), session.apiKey)
  async function save(update: (items: Memory[]) => Memory[]) {
    fail(false)
    try {
      await changeMemories(session, update)
      edit(undefined)
    } catch { fail(true) }
  }
  return <section aria-label={t("已保存的记忆")} className="divide-y">
    <div className="flex items-center justify-between gap-2 py-3">
      <h3 className="font-medium">{t("已保存的记忆")}</h3>
      <Button variant="outline" disabled={!list.length} onClick={() => save(() => [])}>{t("清空记忆")}</Button>
    </div>
    {(error || failed) && <p role="alert" className="text-destructive">{t("无法更新记忆。")}</p>}
    {list.some(m => m.review) && <p className="text-muted-foreground py-3">{t("导入的记忆待确认，编辑并保存后才会使用。")}</p>}
    <form className="flex items-center gap-1 py-2" onSubmit={event => {
      event.preventDefault()
      if (!validText(fresh)) return
      void save(items => items.some(m => m.text === fresh) ? items
        : [...items, { id: crypto.randomUUID(), created: Date.now(), source: "manual", text: fresh }].slice(-100)).then(() => add(""))
    }}>
      <Input aria-label={t("添加记忆")} placeholder={t("添加一条偏好或事实，最多 200 字")} value={added} onChange={e => add(e.target.value)} />
      <Button type="submit" variant="outline" disabled={!validText(fresh)}>{t("添加")}</Button>
    </form>
    {!list.length && <p className="text-muted-foreground py-3">{t("暂无记忆")}</p>}
    {list.map(item => <div key={item.id} className="flex items-center gap-1 py-2">
      {editing?.id === item.id ? <>
        <Input aria-label={t("编辑记忆")} value={editing.text} onChange={e => edit({ ...editing, text: e.target.value })} />
        <Button disabled={!validText(text)} onClick={() => save(items => items.map(m =>
          m.id === item.id ? { id: m.id, text: text!, source: m.source, created: m.created } : m))}>{t("保存")}</Button>
        <Button variant="ghost" onClick={() => edit(undefined)}>{t("取消")}</Button>
      </> : <>
        <span className="min-w-0 flex-1 wrap-anywhere">{item.review && t("待确认 · ")}{item.text}</span>
        <Button variant="ghost" onClick={() => edit(item)}>{t("编辑")}</Button>
        <Button variant="ghost" onClick={() => save(items => items.filter(m => m.id !== item.id))}>{t("删除")}</Button>
      </>}
    </div>)}
  </section>
}
