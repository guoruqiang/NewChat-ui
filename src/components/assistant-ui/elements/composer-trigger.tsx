import { PageContext } from "@/features/pages/context"
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  ComposerPrimitive, defaultDirectiveFormatter, unstable_useSlashCommandAdapter, useAui, useAuiState,
  unstable_useTriggerPopoverScopeContext, type DirectiveFormatter, type TriggerItem, type Unstable_SlashCommand,
} from "@assistant-ui/react"
import { useT } from "@/i18n"
import { useTaskMode, useTools } from "@/lib/chat-options"
import { useCompact, useContextUsage } from "@/components/layout/use-context-check"
import { getAccountId } from "@/lib/api/session"
import { useProjects } from "@/lib/projects"
import { addLibraryFile } from "@/features/attachments/adapter"
import { FileProblem, listFiles, type FileItem } from "@/lib/files"
import { FileNotice, type FileAlert } from "@/features/attachments/file-notice"
import type { DocumentMeta } from "@/features/attachments/limits"
import { composerResets } from "./thread-switch"

const style = "aui-composer-trigger-popover bg-popover text-popover-foreground absolute start-0 bottom-full z-50 mb-2 max-h-[min(36dvh,18rem)] w-64 max-w-full overflow-y-auto overscroll-contain rounded-xl border shadow-sm"

const formatter: DirectiveFormatter = {
  ...defaultDirectiveFormatter,
  // 本机原件编号仅用于取文件，文字里只留下文件名。
  serialize: item => defaultDirectiveFormatter.serialize({ type: "nwafu-file", label: item.label, id: item.label }),
}

function previewKey(name: string, text?: string, image?: string, scans?: string[]) {
  const body = text?.replace(/^<attachment name="[^"\n]*">\n([\s\S]*)\n<\/attachment>$/, "$1")
  return name + "\0" + (body !== undefined ? "text:" + body : image ? "image:" + image : "scans:" + scans?.join("\n"))
}

function Items({ label, empty, attach }: {
  label: string; empty: string; attach?: (item: TriggerItem) => Promise<boolean>
}) {
  const { open, popoverId, highlightedItemId, registerSelectItemOverride, selectItem } = unstable_useTriggerPopoverScopeContext()
  const ready = useRef<TriggerItem>(undefined)
  useEffect(() => {
    if (!attach) return
    return registerSelectItemOverride(item => {
      if (!item.id.startsWith("library-") || ready.current === item) return false
      // 只有资料附到原会话后才让原语插入标签，不在另一会话中补写旧草稿。
      attach(item).then(added => {
        if (!added) return
        ready.current = item
        selectItem(item)
        ready.current = undefined
      })
      return true
    })
  }, [attach, registerSelectItemOverride, selectItem])
  useLayoutEffect(() => {
    if (!open) return
    const menu = document.getElementById(popoverId)!
    const rect = menu.getBoundingClientRect()
    if (rect.top < 8) menu.style.maxHeight = Math.max(44, rect.bottom - 8) + "px"
    if (highlightedItemId) document.getElementById(highlightedItemId)?.scrollIntoView({ block: "nearest" })
  }, [open, popoverId, highlightedItemId])
  return <ComposerPrimitive.TriggerPopoverItems aria-label={label} className="flex flex-col py-1">
    {items => items.length ? items.map((item, index) => (
      <ComposerPrimitive.TriggerPopoverItem key={item.id} item={item} index={index} onMouseDown={e => e.preventDefault()}
        className="hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent flex w-full shrink-0 items-center gap-2 px-3 py-2 text-start transition-colors outline-none">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.label}</span>
        <span title={item.description} className={"text-muted-foreground max-w-1/2 shrink-0 text-xs leading-tight" + (item.id === "research" ? "" : " truncate")}>{item.description}</span>
      </ComposerPrimitive.TriggerPopoverItem>
    )) : <span className="text-muted-foreground px-3 py-2 text-sm">{empty}</span>}
  </ComposerPrimitive.TriggerPopoverItems>
}

export default function ComposerTriggers({ composing, mention, loading, onLoading, review }: {
  composing: boolean; mention: boolean; loading: boolean; onLoading(value: boolean): void; review?(): void
}) {
  const t = useT()
  const aui = useAui()
  const { enabled, choose } = useTools()
  const { selected, running, canToggleCode, toggleCode, canResearch, toggleResearch, searchLabel } = useTaskMode()
  const { current, projects } = useProjects()
  const locked = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.locked)
  const attachments = useAuiState(s => s.composer.attachments)
  const account = getAccountId()!
  const [recent, setRecent] = useState<FileItem[]>()
  const [error, setError] = useState<FileAlert>("")
  const pending = useRef<AbortController>(undefined)

  useEffect(() => {
    // 空会话里再次新建对话会重置草稿，线程编号不变。
    function cancel() {
      if (!pending.current) return
      pending.current.abort()
      pending.current = undefined
      onLoading(false)
    }
    composerResets.addEventListener("reset", cancel)
    return () => {
      composerResets.removeEventListener("reset", cancel)
      cancel()
    }
  }, [onLoading])

  useEffect(() => {
    if (!mention) return
    let active = true
    listFiles(account, locked ? [] : projects.filter(p => !p.review)).then(({ files }) => {
      if (active) setRecent(files.filter(f => !f.artifact).sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)))
    }, () => {
      if (active) {
        setRecent([])
        setError("无法读取本机资料。")
      }
    })
    return () => { active = false }
  }, [account, mention, projects, locked])

  const pages = useContext(PageContext)
  const compact = useCompact()
  const usage = useContextUsage()
  const commands: Unstable_SlashCommand[] = []
  if (canToggleCode) commands.push({ id: "code", description: t("编程"), execute: toggleCode })
  if (review && selected === "code" && !running) commands.push({ id: "review", description: t("审查改动"), execute: review })
  if (enabled.web_search) commands.push({ id: "search", description: t("搜索网页"), execute: () => choose("web_search") })
  if (enabled.image_generation) commands.push({ id: "image", description: t("创建图像"), execute: () => choose("image_generation") })
  if (canResearch) commands.push({ id: "research", description: t("深度研究") + " · " + t(searchLabel), execute: toggleResearch })
  if (pages && !locked) commands.push({ id: "page", description: t("添加到页面"), execute: () => pages.open("") })
  if (compact.ready()) commands.push({ id: "compact", description: t("压缩对话 · 已用 {percent}%", { percent: Math.round(usage.used / usage.limit * 100) }), execute: compact.start })
  const { adapter, action } = unstable_useSlashCommandAdapter({ commands, removeOnExecute: true })

  const items: TriggerItem[] = []
  const used = new Set<string>()
  for (const file of attachments) {
    if (!file.content || file.status.type === "incomplete") continue
    items.push({ type: "file", id: "draft-" + file.id, label: file.name, description: t("附件") })
    const { fileId, info } = file as DocumentMeta
    if (fileId) used.add(fileId)
    else {
      const text = file.content.find(p => p.type === "text")?.text
      const images = file.content.flatMap(p => p.type === "image" ? [p.image] : [])
      used.add(previewKey(file.name, text, info?.scanPages ? undefined : images[0], images))
    }
  }
  if (current && !current.review) current.files.forEach((file, i) => {
    items.push({ type: "file", id: "project-" + i, label: file.name, description: t("项目资料") })
    used.add(file.fileId ?? previewKey(file.name, file.text))
  })
  for (const project of projects) if (project.review) {
    for (const file of project.files) if (file.fileId) used.add(file.fileId)
  }
  const library: FileItem[] = []
  for (const file of recent ?? []) {
    const id = file.original?.id ?? file.fileId
    if (id && used.has(id)) continue
    if (locked && file.original?.projects.length) continue
    if (file.original?.projects.some(id => !projects.some(project => project.id === id && !project.review))) continue
    if (!file.original) {
      const key = previewKey(file.name, file.text, file.image, file.scans)
      if (used.has(key)) continue
      used.add(key)
    }
    if (id) used.add(id)
    library.push(file)
    if (library.length === 50) break
  }
  library.forEach((file, i) => {
    const sameName = items.some(item => item.label === file.name) || library.some(other => other !== file && other.name === file.name)
    const description = sameName && file.sources.length ? file.sources.join("、") : t("资料库")
    items.push({ type: "file", id: "library-" + i, label: file.name, description })
  })
  async function attach(item: TriggerItem) {
    if (loading) return false
    const file = library[Number(item.id.slice("library-".length))]
    const thread = aui.threads.getState().mainThreadId
    const { text, attachments: before } = aui.composer.getState()
    const controller = new AbortController()
    pending.current = controller
    setError("")
    onLoading(true)
    try {
      await addLibraryFile(aui, account, file, controller.signal)
      if (controller.signal.aborted || thread !== aui.threads.getState().mainThreadId || account !== getAccountId()) return false
      const current = aui.composer.getState()
      return current.text === text && current.attachments.some(a =>
        a.name === file.name && a.status.type !== "incomplete" && !before.some(b => b.id === a.id))
    } catch (reason) {
      if (!controller.signal.aborted && aui.threads.getState().mainThreadId === thread)
        setError(reason instanceof FileProblem ? reason.alert : "无法添加资料，请检查当前模型的图片能力。")
      return false
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined
        onLoading(false)
      }
    }
  }

  if (composing) return null
  return <>
    {error && <p role="alert" className="text-destructive px-3 text-sm"><FileNotice message={error} /></p>}
    {mention && <ComposerPrimitive.TriggerPopover char="@" aria-label={t("引用资料")} className={style}
      adapter={{ categories: () => [], categoryItems: () => [], search: query => items.filter(item =>
        item.label.toLowerCase().includes(query.toLowerCase())) }}>
      <ComposerPrimitive.TriggerPopover.Directive formatter={formatter} />
      <Items attach={attach} label={t("引用资料")} empty={t(recent ? "没有匹配的资料" : "正在读取资料…")} />
    </ComposerPrimitive.TriggerPopover>}
    {!!commands.length && <ComposerPrimitive.TriggerPopover char="/" aria-label={t("输入命令")} className={style} adapter={adapter}>
      <ComposerPrimitive.TriggerPopover.Action {...action} />
      <Items label={t("输入命令")} empty={t("没有匹配的命令")} />
    </ComposerPrimitive.TriggerPopover>}
  </>
}
