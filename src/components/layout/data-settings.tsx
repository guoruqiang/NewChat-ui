import { useT, countLabel, localLabel } from "@/i18n"
import { Suspense, useRef, useState } from "react"
import { lazyPart } from "@/lib/lazy"
import { ChevronRightIcon, DownloadIcon, FileDownIcon, Trash2Icon, UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { originalCredential, otherCredential } from "@/features/export/file-options"
import { downloadFile } from "@/features/export/use-export-markdown"
import { usePages } from "@/features/pages/store"
import { syncNow } from "@/features/sync/scheduler"
import { useMemories } from "@/lib/chat-options"
import { memoryLimit } from "@/lib/memories"
import { getSession } from "@/lib/api/session"
import { useProjects, type Project } from "@/lib/projects"
import type { Session } from "@/lib/types"
import type { useChatHistory } from "@/runtime/use-chat-history"

const PinSettings = lazyPart(() => import("@/features/lock/pin"))
const ProjectDialog = lazyPart(() => import("./project-dialog"))

export default function DataSettings({ session, history, working, setWorking, onClear }: {
  session: Session
  history: ReturnType<typeof useChatHistory>
  working: boolean
  setWorking(working: boolean): void
  onClear(): void
}) {
  const t = useT()
  const { projects, error: projectError } = useProjects()
  const [editing, setEditing] = useState<Project>()
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = history.busy || working
  const { pages } = usePages(session.accountId)
  const { list } = useMemories(history.hasThreads ? undefined : session.accountId)

  async function transfer(file?: File) {
    if (busy || getSession() !== session) return
    setError("")
    setMessage("")
    setWorking(true)
    try {
      const { exportConversations, importConversations } = await import("@/features/export/backup")
      if (getSession() !== session) return
      if (file) {
        const text = await file.text()
        if (getSession() !== session) return
        const count = await importConversations(session.accountId, text)
        if (getSession() !== session) return
        setMessage(countLabel(count, "已导入 1 条对话，原有记录已保留。", "已导入 {n} 条对话，原有记录已保留。"))
        await history.reload().catch(() => setError("已导入，请刷新页面查看。"))
        syncNow()
      } else {
        const text = await exportConversations(session.accountId)
        if (getSession() === session) downloadFile(text, "json")
      }
    } catch (error) {
      setError(error instanceof Error && (error.message === memoryLimit || error.message === originalCredential || error.message === otherCredential) ? error.message :
        file ? "导入失败，请检查是否为本站导出的 JSON 备份，以及本机存储空间是否充足。" : "导出失败，请检查浏览器存储权限。")
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="min-w-0 divide-y">
      <section className="grid gap-3 py-4">
        <h3 className="font-medium">{t("对话备份")}</h3>
        <p className="text-muted-foreground text-sm leading-5">
          {t("JSON 备份包含当前账号的对话、附件、项目指令和项目文件。导入会追加记录，原有数据保留。")}
          {t("备份包含页面、记忆和已锁定对话，不含定时检查、PIN 和用量记录。")}
        </p>
        <div className="flex flex-wrap gap-2">
          <input className="hidden" type="file" accept=".json,application/json" aria-label={t("选择对话备份")} ref={fileInput}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) void transfer(file)
            }} />
          <Button variant="outline" size="lg" disabled={busy || !history.hasThreads && !list.length && !pages?.length} onClick={() => transfer()}>
            <DownloadIcon />{t("导出全部对话")}
          </Button>
          <Button variant="outline" size="lg" disabled={busy} onClick={() => fileInput.current?.click()}>
            <UploadIcon />{t("导入备份")}
          </Button>
        </div>
        {error ? <p role="alert" className="text-destructive text-xs">{localLabel(error)}</p> :
          (working || message) && <p role="status" className="text-muted-foreground text-xs">{working ? t("正在处理对话…") : message}</p>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2 py-4">
        <h3 className="font-medium">{t("当前对话")}</h3>
        <Button variant="outline" size="lg" disabled={!history.canExport || busy} onClick={history.exportMarkdown}>
          <FileDownIcon />{t("导出当前对话为 Markdown")}
        </Button>
      </div>
      <Suspense><PinSettings account={session.accountId} /></Suspense>
      <section className="min-w-0 py-4">
        <h3 className="mb-2 font-medium">{t("项目数据")}</h3>
        {projectError ? <p role="alert" className="text-destructive">{t("无法读取本机项目。")}</p> :
          !projects.length && <p className="text-muted-foreground">{t("当前账号暂无本机项目。")}</p>}
        {projects.map(project => (
          <Button key={project.id} variant="ghost" disabled={busy}
            className="h-10 w-full min-w-0 justify-start gap-2 px-1 font-normal"
            onClick={() => setEditing(project)} aria-label={t("管理项目 {name}", { name: project.name })}>
            <span className="min-w-0 truncate">{project.name}</span>
            <span className="text-muted-foreground ml-auto shrink-0 text-xs">
              {project.review ? t("待确认 · ") : ""}{countLabel(project.files.length, "1 个文件", "{n} 个文件")}
            </span>
            <ChevronRightIcon className="text-muted-foreground" />
          </Button>
        ))}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        <h3 className="font-medium">{t("本机记录")}</h3>
        <Button variant="destructive" size="lg" disabled={working} onClick={onClear}>
          <Trash2Icon />{t("清空本机对话记录")}
        </Button>
      </div>
      {editing && <Suspense><ProjectDialog project={editing} onClose={() => setEditing(undefined)} /></Suspense>}
    </div>
  )
}
