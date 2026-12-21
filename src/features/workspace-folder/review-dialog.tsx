import { useEffect, useRef, useState, type SyntheticEvent } from "react"
import { useAuiState } from "@assistant-ui/react"
import { useContextCheck } from "@/components/layout/use-context-check"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { FileNotice, type FileAlert } from "@/features/attachments/file-notice"
import { countCharacters, textLimit } from "@/features/attachments/limits"
import { fileKind } from "@/features/artifacts/types"
import { localLabel, useT } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { useCurrentModel } from "@/lib/chat-options"
import { checkSize, FileProblem } from "@/lib/files"
import { redactCredentials } from "@/runtime/tasks/redact"

export default function ReviewDialog({ close }: { close(): void }) {
  const t = useT()
  const check = useContextCheck("send")
  const model = useCurrentModel()
  const running = useAuiState(s => s.thread.isRunning)
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  function cancel() {
    pending.current?.abort()
    close()
  }
  const [name, setName] = useState("")
  const [text, setText] = useState("")
  const [error, setError] = useState<FileAlert>("")
  const [busy, setBusy] = useState(false)
  async function load(file: File) {
    setBusy(true)
    setError("")
    try {
      checkSize(file.size, 0)
      if (!/\.(patch|diff)$/i.test(file.name)) throw new Error()
      fileKind(file.name)
      const body = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      if (body.includes("\0") || !body.trim()) throw new Error()
      if (countCharacters(body) > textLimit()) return setError("补丁过长，请缩短后再审查。")
      setName(file.name)
      setText(body)
    } catch (error) {
      setError(error instanceof FileProblem ? error.alert : "请选择有效的 .patch 或 .diff 文本文件。")
    } finally { setBusy(false) }
  }
  async function submit(event: SyntheticEvent) {
    try { checkSize(new Blob([text]).size, 0) }
    catch (error) {
      if (error instanceof FileProblem) { setError(error.alert); return }
      throw error
    }
    if (countCharacters(text) > textLimit()) return setError("补丁过长，请缩短后再审查。")
    const key = getSession()?.apiKey
    const safe = redactCredentials(name || "changes.patch", key)
    setBusy(true)
    pending.current = new AbortController()
    await check(event, { signal: pending.current.signal, onSent: close, review: {
      role: "user", id: "", createdAt: new Date(), metadata: { custom: { reviewDiff: true } },
      content: [{ type: "text", text: "请审查附件中的差异，按「文件:行 — 问题 — 建议」列出问题。" }],
      attachments: [{ id: crypto.randomUUID(), name: safe, type: "document", status: { type: "complete" }, contentType: "text/plain",
        content: [{ type: "text", text: `<attachment name="${safe}">\n${redactCredentials(text, key)}\n</attachment>` }] }],
    } })
    setBusy(false)
  }

  return <Dialog open onOpenChange={open => { if (!open) cancel() }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
      <DialogTitle>{t("审查改动")}</DialogTitle>
      <DialogDescription>{t("粘贴差异或上传 .patch、.diff 文件。只审查，不修改文件。")}</DialogDescription>
      <div className="flex min-w-0 items-center gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => picker.current!.click()}>{t("上传补丁")}</Button>
        <span className="truncate">{name}</span>
        <input hidden ref={picker} type="file" accept=".patch,.diff" aria-label={t("上传补丁")}
          onChange={e => { const file = e.target.files?.[0]; if (file) void load(file); e.target.value = "" }} />
      </div>
      <Textarea className="max-h-[40dvh] min-h-36 font-mono" aria-label={t("粘贴差异")} value={text}
        disabled={busy} onChange={e => { setText(e.target.value); setError("") }} />
      {error && <p role="alert">{typeof error === "string" ? localLabel(error) : <FileNotice message={error} />}</p>}
      {model?.tools === false && <p role="alert">{t("当前模型不支持任务工具，请切换模型或返回聊天。")}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={cancel}>{t("取消")}</Button>
        <Button type="button" disabled={busy || running || !text.trim() || !model || model.tools === false} onClick={submit}>{t("开始审查")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
