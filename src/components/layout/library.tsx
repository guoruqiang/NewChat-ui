import { useBeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { useOpenFile } from "./artifact-context"
import type { ArtifactIndex } from "@/features/artifacts/types"
import { refOf } from "@/features/artifacts/types"
import { useT, countLabel, getLanguage, translate, localLabel } from "@/i18n"
import { useContext, useEffect, useState } from "react"
import { useAui, useAuiState } from "@assistant-ui/react"
import { ChevronRightIcon, DownloadIcon, FileTextIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { getAccountId, getSession } from "@/lib/api/session"
import { originalIssue } from "@/features/export/file-options"
import { useTools } from "@/lib/chat-options"
import { useProjects } from "@/lib/projects"
import { messageChanges } from "@/lib/storage"
import { PageContext } from "@/features/pages/context"
import { site } from "@/config/site"
import { addLibraryFile } from "@/features/attachments/adapter"
import { truncatedLabel } from "@/features/attachments/limits"
import { FileNotice, type FileAlert } from "@/features/attachments/file-notice"
import { registerFileOptions } from "@/features/export/file-options"
import { downloadBlob } from "@/features/export/use-export-markdown"
import {
  listFiles, type FileItem, deleteOriginal, FileProblem, formatSize, listArtifacts, listOriginals, readOriginal, storageError, usedBytes, type FileEntry,
} from "@/lib/files"
import { Image } from "@/components/assistant-ui/elements/image"

function usage(bytes: number, artifacts = 0) {
  return translate(artifacts ? "原件与成果已用 {size} / {limit}" : "原件已用 {size} / {limit}", { size: formatSize(bytes + artifacts), limit: formatSize(site.maxStorageMB * 1024 * 1024) })
}

export function StorageRow({ account, busy, onNavigate }: { account: string; busy: boolean; onNavigate(): void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [include, setInclude] = useState(false)
  const [error, setError] = useState<FileAlert>("")
  const [label, setLabel] = useState("读取已用空间…")
  const { projects } = useProjects()
  useEffect(() => registerFileOptions(account, { include, report: setError }), [account, include])
  useEffect(() => {
    if (open || busy) return
    let active = true
    Promise.all([listOriginals(account), listArtifacts(account)]).then(([items, files]) => { if (active) setLabel(usage(usedBytes(items), usedBytes(files))) },
      () => { if (active) setLabel("无法读取已用空间") })
    return () => { active = false }
  }, [account, open, busy, projects])
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b py-3">
      <Button variant="ghost" className="min-w-0 gap-2 px-0" disabled={busy} onClick={() => setOpen(true)}>
        {t("资料库")}<span className="text-muted-foreground truncate text-xs font-normal">{localLabel(label)}</span><ChevronRightIcon />
      </Button>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" checked={include} disabled={busy} onChange={e => setInclude(e.target.checked)} />
        {t("包含原始文件")}
      </label>
      {error && <p role="alert" className="text-destructive text-xs"><FileNotice message={error} /></p>}
      {open && <Library panel="资料库" onClose={() => setOpen(false)} onNavigate={onNavigate} />}
    </div>
  )
}

async function availableSpace() {
  try {
    const estimate = await navigator.storage?.estimate?.()
    if (estimate?.quota !== undefined && estimate.usage !== undefined) {
      return formatSize(Math.max(0, estimate.quota - estimate.usage))
    }
  } catch { /* 只显示本站原件用量。 */ }
}

export default function Library({ panel, onClose, onNavigate }: {
  panel: "资料库" | "图像" | "工具"; onClose(): void; onNavigate?(): void
}) {
  const t = useT()
  const aui = useAui()
  const threadId = useAuiState(s => s.threadListItem.remoteId)
  const begin = useBeginThreadSwitch()
  const openFile = useOpenFile()
  function locate(file: ArtifactIndex, open: boolean) {
    const item = aui.threads.getState().threadItems.find(item => item.remoteId === file.threadId)
    if (!item || item.custom?.locked) return
    const id = item.id
    if (aui.threads.getState().mainThreadId !== id) {
      begin(id)
      aui.threads.switchToThread(id, { unarchive: false })
    }
    onClose()
    onNavigate?.()
    if (open) openFile({ threadId: file.threadId, file: refOf(file) })
  }
  const { projects } = useProjects()
  const { choose, enabled } = useTools()
  const pages = useContext(PageContext)
  const [data, setData] = useState<Awaited<ReturnType<typeof listFiles>>>()
  const [available, setAvailable] = useState<string>()
  const [confirm, setConfirm] = useState<FileItem>()
  const [version, setVersion] = useState(0)
  const [query, setQuery] = useState("")
  const pictures = panel === "图像"
  const [filter, setFilter] = useState(pictures ? "生成" : "全部")
  const [error, setError] = useState<FileAlert>("")
  const account = getAccountId()
  const separator = getLanguage() === "en" ? ", " : "、"
  const tools = panel === "工具"
  useEffect(() => {
    if (tools || !account) return
    let active = true
    availableSpace().then(value => { if (active) setAvailable(value) })
    listFiles(account, projects).then(result => { if (active) setData(result) },
      () => { if (active) setError("无法读取本机资料。") })
    return () => { active = false }
  }, [tools, account, projects, version])
  // 列表打开期间，后台取回的图片写进历史后重新读取。
  useEffect(() => {
    if (tools || !account) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setVersion(v => v + 1), 300)
    }
    messageChanges.addEventListener(account, refresh)
    return () => {
      clearTimeout(timer)
      messageChanges.removeEventListener(account, refresh)
    }
  }, [tools, account])

  async function download(file: FileEntry) {
    if (!account) return
    try {
      const blob = await readOriginal(account, file.id)
      const issue = await originalIssue(file.name, blob, getSession()?.apiKey)
      if (account !== getAccountId()) return
      if (issue) return setError("原件名称或内容含有凭据，已取消下载。")
      setError("")
      downloadBlob(blob, file.name)
    } catch { setError("无法读取原件，请重新打开资料库。") }
  }

  async function remove(file: FileEntry) {
    if (!account) return
    try {
      await deleteOriginal(account, file.id)
      setVersion(v => v + 1)
      setError("")
      setConfirm(undefined)
    } catch { setError(storageError) }
  }

  async function add(file: FileItem) {
    if (!account) return
    try {
      await addLibraryFile(aui, account, file)
      onClose()
      onNavigate?.()
    } catch (error) { setError(error instanceof FileProblem ? error.alert : "无法添加资料，请检查当前模型的图片能力。") }
  }
  // 生成的文件里也有文档成果，图像只列真正的图片。扫描件按文档处理。
  const matches = (data?.files ?? []).filter(f => !pictures || !f.scans && !f.artifact && (f.image || f.original?.type.startsWith("image/"))).filter(f =>
    (filter === "全部" || filter === (f.generated ? "生成" : "上传")) &&
    [f.name, ...f.aliases ?? []].some(name => name.toLowerCase().includes(query.toLowerCase())))

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[86dvh] overflow-auto rounded-2xl p-5 sm:max-w-lg">
        <DialogTitle>{t(panel)}</DialogTitle>
        <DialogDescription>{tools ? t("选择后，在输入框中提问。联网和生图由当前渠道提供，可能额外计费。") :
          t(pictures ? "这里是本机对话里的图片。" : "这里保存了本机的项目资料、对话附件、生成的图片和成果。")}</DialogDescription>
        {tools ? <>
          {(["web_search", "image_generation", "local"] as const).map((key, index) => (
            <Button key={key} disabled={!enabled[key]} variant="outline" className="h-auto justify-start rounded-xl p-3"
              onClick={() => { choose(key); onClose(); onNavigate?.() }}>
              {t((["搜索网页", "创建图像或贴纸", "本机工具（计算器、字数统计）"] as const)[index])}
            </Button>
          ))}
          <p className="text-muted-foreground text-xs">{t("本机工具仅处理模型给出的参数，结果将回传给模型继续回答。")}</p>
        </> : confirm?.original ? <>
          <h3 className="font-medium wrap-anywhere">{t("删除「{name}」的原件？", { name: confirm.name })}</h3>
          {!!confirm.sources.length && <p className="wrap-anywhere">{t("{sources} 将无法再下载原件。", { sources: confirm.sources.join(separator) })}</p>}
          <p className="text-muted-foreground">{t("此操作无法撤销。已有对话、项目中的文字和处理后的图片会保留。")}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(undefined)}>{t("取消")}</Button>
            <Button variant="destructive" onClick={() => remove(confirm.original!)}>{t("确认删除")}</Button>
          </div>
        </> : <>
          {pictures && <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={!enabled.image_generation}
              onClick={() => { pages?.close(); choose("image_generation"); onClose(); onNavigate?.() }}><PlusIcon />{t("创建图像")}</Button>
            {!enabled.image_generation && <span className="text-muted-foreground text-xs">{t("当前模型未启用图像生成")}</span>}
          </div>}
          {data && <p className="text-muted-foreground text-xs">
            {usage(data.used, data.artifacts)}{available && t(" · 浏览器可用约 {size}", { size: available })}
          </p>}
          <Input aria-label={t("搜索资料")} placeholder={t("搜索资料")} value={query} onChange={e => setQuery(e.target.value)} />
          <div className="flex gap-1" role="group" aria-label={t("文件来源")}>
            {["全部", "上传", "生成"].map(value => (
              <Button key={value} size="sm" variant={filter === value ? "secondary" : "ghost"}
                aria-pressed={filter === value} onClick={() => setFilter(value)}>{localLabel(value)}</Button>
            ))}
          </div>
          {!matches.length && !error && <p className="text-muted-foreground py-8 text-center">
            {!data ? t("正在读取…") : query || !pictures && filter !== "全部" ? t("没有匹配的资料") : t(pictures ? "暂无图片" : "暂无本机资料")}
          </p>}
          {matches.map((file, i) => file.artifact ? (
            <div key={file.artifact.id} className="flex min-w-0 flex-wrap items-center gap-2">
              <FileTextIcon className="size-5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <button type="button" className="block w-full truncate text-start hover:underline"
                  aria-label={t("打开 {name}", { name: file.name })} onClick={() => locate(file.artifact!, true)}>{file.name}</button>
                <p className="text-muted-foreground text-xs wrap-anywhere">{t("来源：成果")} · v{file.artifact.version} · {file.sources.join(separator)}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => locate(file.artifact!, false)}>{t("打开所属对话")}</Button>
            </div>
          ) : (
            <div key={file.original?.id ?? i} className="relative flex min-w-0 items-start gap-3">
              {file.image ? <Image.Zoom src={file.image} alt={file.name} imageId={threadId === file.imageThread ? file.imageId : undefined}
                onEdit={() => { onClose(); onNavigate?.() }}>
                <img src={file.image} alt={file.name} className="size-14 rounded-lg object-cover" />
              </Image.Zoom> : <FileTextIcon className="mt-2 size-5 shrink-0" />}
              <div className="min-w-0 flex-1 space-y-1">
                <details>
                  <summary className={`cursor-pointer truncate py-1.5 ${file.original ? "mr-26" : "mr-10"}`} title={file.name}>
                    {file.name}
                  </summary>
                  {file.scans ? <div className="max-h-52 overflow-auto">
                    {file.scans.map((src, index) => <img key={index} src={src} alt={t("第 {n} 页", { n: index + 1 })} loading="lazy" />)}
                  </div> : file.image ? <Image.Actions part={{ type: "image", image: file.image }} /> :
                    <p className="mt-1 max-h-52 overflow-auto text-xs wrap-anywhere whitespace-pre-wrap">{file.text ?? t("请下载原件查看。")}</p>}
                </details>
                <div className="text-muted-foreground text-xs leading-5 wrap-anywhere">
                  {file.original ? <p>{formatSize(file.original.size)} · {t("{date} 添加", { date: new Date(file.original.addedAt).toLocaleString(getLanguage()) })}</p>
                    : <p>{file.image || file.scans ? t("仅保存图片") : t("仅保存正文")}</p>}
                  {file.generated && <p>{t("来源：生成")}</p>}
                  {file.scans && <p>{countLabel(file.scans.length, "扫描件 · 前 1 页", "扫描件 · 前 {n} 页")}</p>}
                  {truncatedLabel(file.info) && <p>{truncatedLabel(file.info)}</p>}
                  {file.aliases && <p>{t("其他文件名：{names}", { names: file.aliases.join(separator) })}</p>}
                  <p>{file.sources.join(separator) || t("尚未用于对话或项目")}</p>
                </div>
              </div>
              <div className="absolute top-0 right-0 flex items-center">
                {file.original && <>
                  <Button variant="ghost" size="icon" title={t("下载原件")} aria-label={t("下载原件 {name}", { name: file.name })}
                    onClick={() => download(file.original!)}><DownloadIcon /></Button>
                  <Button variant="ghost" size="icon" title={t("删除原件")} aria-label={t("删除原件 {name}", { name: file.name })}
                    onClick={() => { setError(""); setConfirm(file) }}><Trash2Icon /></Button>
                </>}
                <Button size="icon" variant="outline" title={t("添加到对话")} aria-label={t("添加到对话 {name}", { name: file.name })} onClick={() => add(file)}><PlusIcon /></Button>
              </div>
            </div>
          ))}
        </>}
        {error && <p role="alert" className="text-destructive"><FileNotice message={error} /></p>}
      </DialogContent>
    </Dialog>
  )
}
