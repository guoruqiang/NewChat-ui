import { useT, countLabel } from "@/i18n"
import { useState } from "react"
import { useAui } from "@assistant-ui/react"
import { FileTextIcon, PaperclipIcon, Trash2Icon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { getAccountId } from "@/lib/api/session"
import { saveProject, useProjects, type Project, type ProjectDraftFile } from "@/lib/projects"
import { FileProblem, prepareOriginal, storageError } from "@/lib/files"
import { FileNotice, type FileAlert } from "@/features/attachments/file-notice"
import { documentTypes, readDocument } from "@/features/attachments/adapter"
import { AttachmentError, truncatedLabel } from "@/features/attachments/limits"

type Props = { project?: Project; onClose(): void; onCreate?(id: string): void }

export default function ProjectDialog({ project, onClose, onCreate }: Props) {
  const t = useT()
  const aui = useAui()
  const account = getAccountId()
  const [files, setFiles] = useState<ProjectDraftFile[]>(project?.files ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FileAlert>("")
  const [pinned, setPinned] = useState(project?.pinned)
  const [remove, setRemove] = useState(false)

  async function upload(file: File) {
    if (!account) return
    setBusy(true)
    setError("")
    try {
      const original = await prepareOriginal(account, file, files.flatMap(f => f.original ?? []))
      const { text, info } = await readDocument(file, new AbortController().signal)
      setFiles(prev => [...prev, { name: file.name, text, info, fileSize: file.size, original }])
    } catch (error) {
      setError(error instanceof FileProblem ? error.alert : error instanceof AttachmentError ? error.message : "无法提取文字，请选择有文字的 PDF、Word 或文本文件。")
    }
    finally { setBusy(false) }
  }

  async function save(data: FormData) {
    if (!account) return
    const name = String(data.get("name") ?? "").trim()
    if (!name && !remove) return setError("请填写项目名称。")
    const id = project?.id ?? crypto.randomUUID()
    const instructions = String(data.get("instructions") ?? "").trim()
    setBusy(true)
    try {
      await saveProject(account, { id, name, instructions, files, pinned }, remove)
      if (remove) {
        for (const thread of aui.threads.getState().threadItems) {
          if (thread.custom?.projectId !== id) continue
          const { projectId: _id, ...custom } = thread.custom
          aui.threads.item({ id: thread.id }).updateCustom(custom)
        }
      } else if (!project) onCreate?.(id)
      onClose()
    } catch (error) { setError(error instanceof FileProblem ? error.alert : storageError) }
    finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-auto rounded-2xl p-5 sm:max-w-md">
        <DialogTitle>{remove ? t("删除项目？") : project ? t("项目设置") : t("新建项目")}</DialogTitle>
        <DialogDescription>{remove ? t("项目指令和项目文件会从本机删除，已有对话保留在最近列表中。") :
          t("项目保存在此浏览器。项目指令和文件正文会随项目内每次提问发送给当前模型。")}</DialogDescription>
        {project?.review && <p className="text-sm">{t("请检查导入的指令和文件，点击「保存项目」后才会用于提问。")}</p>}
        <form onSubmit={e => {
          e.preventDefault()
          e.stopPropagation()
          void save(new FormData(e.currentTarget))
        }} className="grid min-w-0 gap-4">
          <div hidden={remove} className="grid min-w-0 gap-4">
            {project && <Button variant="outline" type="button" className="justify-self-start" disabled={busy}
              onClick={() => setPinned(pinned ? undefined : Date.now())}>{pinned ? t("取消置顶") : t("置顶项目")}</Button>}
            <label className="grid gap-1.5">{t("项目名称")}
              <Input name="name" placeholder={t("例如，毕业论文")} defaultValue={project?.name} maxLength={80} />
            </label>
            <label className="grid gap-1.5">{t("项目指令")}
              <Textarea name="instructions" defaultValue={project?.instructions} placeholder={t("告诉助手这个项目的目标和回答偏好")} rows={4} />
            </label>
            <div className="grid min-w-0 gap-2">
              {files.map((file, index) => (
                <div key={index} className="flex min-w-0 items-start gap-2">
                  <FileTextIcon className="mt-2 size-4 shrink-0" />
                  <details className="min-w-0 flex-1 py-1">
                    <summary className="cursor-pointer truncate">{file.name} · {countLabel(file.info?.characters ?? file.text.length, "1 字", "{n} 字")}</summary>
                    <p className="bg-muted mt-1 max-h-36 overflow-auto rounded-lg p-2 text-xs wrap-anywhere whitespace-pre-wrap">{file.text}</p>
                  </details>
                  {truncatedLabel(file.info) && <span className="text-muted-foreground py-1 text-xs">{truncatedLabel(file.info)}</span>}
                  <Button aria-label={t("移除 {name}", { name: file.name })} type="button" variant="ghost" size="icon-sm" disabled={busy}
                    onClick={() => setFiles(files.filter((_, i) => i !== index))}><XIcon /></Button>
                </div>
              ))}
              <label className="hover:bg-muted relative flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed p-2">
                <PaperclipIcon className="size-4" />{t("添加项目文件")}
                <input type="file" className="absolute inset-0 w-full cursor-pointer opacity-0" accept={documentTypes} disabled={busy}
                  onChange={e => {
                    const file = e.currentTarget.files?.[0]
                    if (file) void upload(file)
                    e.currentTarget.value = ""
                  }} />
              </label>
            </div>
          </div>
          {error && <p role="alert" className="text-destructive"><FileNotice message={error} /></p>}
          <div className="flex gap-2">
            {project && !remove && <Button variant="ghost" type="button" disabled={busy} className="text-destructive"
              onClick={() => setRemove(true)}><Trash2Icon />{t("删除项目")}</Button>}
            <Button className="ml-auto" variant="outline" type="button" disabled={busy}
              onClick={() => remove ? setRemove(false) : onClose()}>{t("取消")}</Button>
            <Button type="submit" variant={remove ? "destructive" : "default"} disabled={busy}>
              {busy ? t("处理中…") : remove ? t("确认删除") : project ? t("保存项目") : t("创建项目")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function MoveThread({ onClose }: { onClose(): void }) {
  const t = useT()
  const aui = useAui()
  const { projects } = useProjects()
  const current = aui.threadListItem.getState().custom?.projectId
  function move(projectId?: string) {
    const { projectId: _old, ...custom } = aui.threadListItem.getState().custom ?? {}
    aui.threadListItem.updateCustom(projectId ? { ...custom, projectId } : custom)
    onClose()
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[85dvh] gap-2 overflow-auto">
        <DialogTitle>{t("移至项目")}</DialogTitle>
        <DialogDescription>{t("移动后，后续提问会使用目标项目的指令和资料。")}</DialogDescription>
        {!projects.length && <p>{t("请先在侧栏新建项目。")}</p>}
        {projects.map(p => <Button key={p.id} variant="ghost" className="justify-start truncate" disabled={p.id === current}
          onClick={() => move(p.id)}>{p.name}</Button>)}
        {!!current && <Button variant="outline" onClick={() => move()}>{t("移出项目")}</Button>}
      </DialogContent>
    </Dialog>
  )
}
