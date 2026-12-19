import { useEffect, useState } from "react"
import { useAui, type ThreadMessage } from "@assistant-ui/react"
import { getMany } from "idb-keyval"
import { ChevronRightIcon, DownloadIcon, FileTextIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { getAccountId } from "@/lib/api/session"
import { chatStore, createChatStorage, prefixFor } from "@/lib/storage"
import { useTools } from "@/lib/chat-options"
import { useProjects, type Project } from "@/lib/projects"
import { site } from "@/config/site"
import { attachmentBytes, libraryFile } from "@/features/attachments/adapter"
import { loadScans } from "@/features/attachments/scans"
import { truncatedLabel, type DocumentInfo, type DocumentMeta } from "@/features/attachments/limits"
import { FileNotice } from "@/features/attachments/file-notice"
import { registerFileOptions } from "@/features/export/file-options"
import { downloadBlob } from "@/features/export/use-export-markdown"
import {
  checkSize, deleteOriginal, FileProblem, formatSize, listOriginals, readOriginal, storageError, usedBytes, type FileEntry,
} from "@/lib/files"
import { Image } from "@/components/assistant-ui/elements/image"

type FileItem = {
  name: string; text?: string; image?: string; fileId?: string; original?: FileEntry; sources: string[]; aliases?: string[]
  info?: DocumentInfo; scans?: string[]; generated?: boolean
}

async function listFiles(account: string, projects: Project[]) {
  const { threads } = await createChatStorage(account).list()
  const originals = await listOriginals(account)
  const files: FileItem[] = originals.map(original => ({
    name: original.name, original, generated: original.origin === "generated", sources: [
      ...original.projects.map(id => "项目「" + (projects.find(p => p.id === id)?.name || "未命名") + "」"),
      ...original.threads.map(id => "对话「" + (threads.find(t => t.remoteId === id)?.title || "未命名") + "」"),
    ],
  }))
  const byId = new Map(files.map(f => [f.original!.id, f]))
  function preview(item: Omit<FileItem, "sources">, source: string) {
    const saved = item.fileId && byId.get(item.fileId)
    if (!saved) {
      files.push({ ...item, sources: [source] })
      return
    }
    if (item.name !== saved.name && !saved.aliases?.includes(item.name)) (saved.aliases ??= []).push(item.name)
    saved.text ??= item.text
    saved.image ??= item.image
    saved.info ??= item.info
    saved.scans ??= item.scans
  }
  for (const project of projects) {
    for (const file of project.files) preview(file, "项目「" + project.name + "」")
  }
  const records = await getMany<string>(threads.map(t => prefixFor(account) + "messages:" + t.remoteId), chatStore)
  for (const [index, record] of records.entries()) {
    if (!record) continue
    const source = "对话「" + (threads[index].title || "未命名") + "」"
    const raw = await loadScans(account, threads[index].remoteId, record)
    const { messages } = JSON.parse(raw) as { messages: { message: ThreadMessage }[] }
    for (const { message } of messages) {
      for (const file of message.attachments ?? []) {
        const { fileId, info } = file as DocumentMeta
        if (info?.scanPages) {
          const scans = file.content.flatMap(p => p.type === "image" ? [p.image] : [])
          preview({ name: file.name, fileId, info, scans }, source)
          continue
        }
        for (const part of file.content) {
          if (part.type === "text") preview({ name: file.name, fileId, info, text: part.text }, source)
          if (part.type === "image") preview({ name: file.name, fileId, image: part.image }, source)
        }
      }
      for (const part of message.content) {
        if (part.type === "image") preview({
          name: part.filename || "图片", image: part.image, generated: message.role === "assistant",
          fileId: (part as DocumentMeta).fileId,
        }, source)
      }
    }
  }
  return { files, used: usedBytes(originals) }
}

function usage(bytes: number) {
  return `原件已用 ${formatSize(bytes)} / ${formatSize(site.maxStorageMB * 1024 * 1024)}`
}

export function StorageRow({ account, busy, onNavigate }: { account: string; busy: boolean; onNavigate(): void }) {
  const [open, setOpen] = useState(false)
  const [include, setInclude] = useState(false)
  const [error, setError] = useState("")
  const [label, setLabel] = useState("读取已用空间…")
  const { projects } = useProjects()
  useEffect(() => registerFileOptions(account, { include, report: setError }), [account, include])
  useEffect(() => {
    if (open || busy) return
    let active = true
    listOriginals(account).then(items => { if (active) setLabel(usage(usedBytes(items))) },
      () => { if (active) setLabel("无法读取已用空间") })
    return () => { active = false }
  }, [account, open, busy, projects])
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b py-3">
      <Button variant="ghost" className="min-w-0 gap-2 px-0" disabled={busy} onClick={() => setOpen(true)}>
        资料库<span className="text-muted-foreground truncate text-xs font-normal">{label}</span><ChevronRightIcon />
      </Button>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" checked={include} disabled={busy} onChange={e => setInclude(e.target.checked)} />
        包含原始文件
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
  panel: "资料库" | "工具"; onClose(): void; onNavigate?(): void
}) {
  const aui = useAui()
  const { projects } = useProjects()
  const { choose, enabled } = useTools()
  const [data, setData] = useState<Awaited<ReturnType<typeof listFiles>>>()
  const [available, setAvailable] = useState<string>()
  const [confirm, setConfirm] = useState<FileItem>()
  const [version, setVersion] = useState(0)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("全部")
  const [error, setError] = useState("")
  const account = getAccountId()
  const tools = panel === "工具"
  useEffect(() => {
    if (tools || !account) return
    let active = true
    availableSpace().then(value => { if (active) setAvailable(value) })
    listFiles(account, projects).then(result => { if (active) setData(result) },
      () => { if (active) setError("无法读取本机资料。") })
    return () => { active = false }
  }, [tools, account, projects, version])

  async function download(file: FileEntry) {
    if (!account) return
    try {
      const blob = await readOriginal(account, file.id)
      if (account === getAccountId()) downloadBlob(blob, file.name)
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
      const used = attachmentBytes(aui.composer.getState().attachments)
      if (file.original) {
        checkSize(file.original.size, used)
        const blob = await readOriginal(account, file.original.id)
        if (account !== getAccountId()) return
        await aui.composer.addAttachment(libraryFile(blob, file.name, file))
      } else if (file.image) {
        checkSize(atob(file.image.split(",")[1]).length, used)
        await aui.composer.addAttachment({ name: file.name, type: "image", contentType: file.image.slice(5, file.image.indexOf(";")),
          content: [{ type: "image", image: file.image }] })
      } else {
        const preview = libraryFile(undefined, file.name, file)
        checkSize(preview.size, used)
        await aui.composer.addAttachment(preview)
      }
      onClose()
      onNavigate?.()
    } catch (error) { setError(error instanceof FileProblem ? error.message : "无法添加资料，请检查当前模型的图片能力。") }
  }
  const matches = (data?.files ?? []).filter(f =>
    (filter === "全部" || filter === (f.generated ? "生成" : "上传")) &&
    [f.name, ...f.aliases ?? []].some(name => name.toLowerCase().includes(query.toLowerCase())))

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[86dvh] overflow-auto rounded-2xl p-5 sm:max-w-lg">
        <DialogTitle>{panel}</DialogTitle>
        <DialogDescription>{tools ? "选择后，在输入框中提问。联网和生图由当前渠道提供，可能额外计费。" :
          "这里保存了本机的项目资料、对话附件和生成的图片。"}</DialogDescription>
        {tools ? <>
          {(["web_search", "image_generation", "local"] as const).map((key, index) => (
            <Button key={key} disabled={!enabled[key]} variant="outline" className="h-auto justify-start rounded-xl p-3"
              onClick={() => { choose(key); onClose(); onNavigate?.() }}>
              {["搜索网页", "创建图像或贴纸", "本机工具（计算器、字数统计）"][index]}
            </Button>
          ))}
          <p className="text-muted-foreground text-xs">本机工具仅处理模型给出的参数，结果将回传给模型继续回答。</p>
        </> : confirm?.original ? <>
          <h3 className="font-medium wrap-anywhere">删除「{confirm.name}」的原件？</h3>
          {!!confirm.sources.length && <p className="wrap-anywhere">{confirm.sources.join("、")} 将无法再下载原件。</p>}
          <p className="text-muted-foreground">此操作无法撤销。已有对话、项目中的文字和处理后的图片会保留。</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(undefined)}>取消</Button>
            <Button variant="destructive" onClick={() => remove(confirm.original!)}>确认删除</Button>
          </div>
        </> : <>
          {data && <p className="text-muted-foreground text-xs">
            {usage(data.used)}{available && " · 浏览器可用约 " + available}
          </p>}
          <Input aria-label="搜索资料" placeholder="搜索资料" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="flex gap-1" role="group" aria-label="文件来源">
            {["全部", "上传", "生成"].map(value => (
              <Button key={value} size="sm" variant={filter === value ? "secondary" : "ghost"}
                aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</Button>
            ))}
          </div>
          {!matches.length && !error && <p className="text-muted-foreground py-8 text-center">
            {!data ? "正在读取…" : query || filter !== "全部" ? "没有匹配的资料" : "暂无本机资料"}
          </p>}
          {matches.map((file, i) => (
            <div key={file.original?.id ?? i} className="relative flex min-w-0 items-start gap-3">
              {file.image ? <Image.Zoom src={file.image} alt={file.name}>
                <img src={file.image} alt={file.name} className="size-14 rounded-lg object-cover" />
              </Image.Zoom> : <FileTextIcon className="mt-2 size-5 shrink-0" />}
              <div className="min-w-0 flex-1 space-y-1">
                <details>
                  <summary className={`cursor-pointer truncate py-1.5 ${file.original ? "mr-26" : "mr-10"}`} title={file.name}>
                    {file.name}
                  </summary>
                  {file.scans ? <div className="max-h-52 overflow-auto">
                    {file.scans.map((src, index) => <img key={index} src={src} alt={`第 ${index + 1} 页`} loading="lazy" />)}
                  </div> : file.image ? <Image.Actions part={{ type: "image", image: file.image }} /> :
                    <p className="mt-1 max-h-52 overflow-auto text-xs wrap-anywhere whitespace-pre-wrap">{file.text ?? "请下载原件查看。"}</p>}
                </details>
                <div className="text-muted-foreground text-xs leading-5 wrap-anywhere">
                  {file.original ? <p>{formatSize(file.original.size)} · {new Date(file.original.addedAt).toLocaleString("zh-CN")} 添加</p>
                    : <p>{file.image || file.scans ? "仅保存图片" : "仅保存正文"}</p>}
                  {file.generated && <p>来源：生成</p>}
                  {file.scans && <p>扫描件 · 前 {file.scans.length} 页</p>}
                  {truncatedLabel(file.info) && <p>{truncatedLabel(file.info)}</p>}
                  {file.aliases && <p>其他文件名：{file.aliases.join("、")}</p>}
                  <p>{file.sources.join("、") || "尚未用于对话或项目"}</p>
                </div>
              </div>
              <div className="absolute top-0 right-0 flex items-center">
                {file.original && <>
                  <Button variant="ghost" size="icon" title="下载原件" aria-label={"下载原件 " + file.name}
                    onClick={() => download(file.original!)}><DownloadIcon /></Button>
                  <Button variant="ghost" size="icon" title="删除原件" aria-label={"删除原件 " + file.name}
                    onClick={() => { setError(""); setConfirm(file) }}><Trash2Icon /></Button>
                </>}
                <Button size="icon" variant="outline" title="添加到对话" aria-label={"添加到对话 " + file.name} onClick={() => add(file)}><PlusIcon /></Button>
              </div>
            </div>
          ))}
        </>}
        {error && <p role="alert" className="text-destructive"><FileNotice message={error} /></p>}
      </DialogContent>
    </Dialog>
  )
}
