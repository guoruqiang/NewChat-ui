import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { lazyPart } from "@/lib/lazy"
import { TextMessagePartProvider, useAui, useAuiState } from "@assistant-ui/react"
import { ChevronDownIcon } from "lucide-react"
import { CanvasSplit, CanvasSplitBody, CanvasSplitDocument, CanvasSplitHeader } from "@/components/assistant-ui/elements/canvas-split"
import { MarkdownText } from "@/components/assistant-ui/elements/deferred-markdown"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { getAccountId, getSession } from "@/lib/api/session"
import { useFeature } from "@/lib/chat-options"
import { FileProblem, storageError } from "@/lib/files"
import { limitMessage } from "@/i18n/files"
import { localLabel, useT } from "@/i18n"
import { generation, listen, loadArtifact, saveArtifact, type Change } from "./store"
import { grantRevision } from "./grant"
import { selectRange, type Revision } from "./selection"
import { codeCredential, downloadDraft } from "./download"
import { refOf, versionOf, type Artifact, type ArtifactRef, type FileScope } from "./types"

const Review = lazyPart(() => import("./code/review"))
const HtmlPreview = lazyPart(() => import("./code/review").then(module => ({ default: module.Preview })))
const OfficePreview = lazyPart(() => import("./office/preview"))
const SheetPreview = lazyPart(() => import("./office/preview").then(module => ({ default: module.SheetPreview })))
type Drafts = Map<string, { text: string; version: number }>
type Props = { scope: FileScope; file: ArtifactRef; drafts: Drafts; preview?: boolean; close(): void }

export default function Workspace({ scope, file, drafts, preview, close }: Props) {
  const t = useT()
  const panel = useRef<HTMLDivElement>(null)
  const { account, threadId, temporary } = scope
  const rev = useSyncExternalStore(listen, generation)
  const [attempt, retry] = useState(0)
  const [loaded, setLoaded] = useState<Artifact>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    loadArtifact({ account, threadId, temporary }, file.id).then(data => {
      if (live) { setLoaded(data); setFailed(false) }
    }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [account, threadId, temporary, file.id, rev, attempt])
  useLayoutEffect(() => { if (!preview) panel.current?.focus({ preventScroll: true }) }, [preview])
  return <section aria-label={t("成果工作区")} ref={panel} tabIndex={-1}
    className="bg-background fixed inset-x-0 z-40 flex min-w-0 flex-col outline-none max-md:top-[var(--visible-top,0px)] max-md:h-[var(--visible-height,100dvh)] max-md:pb-(--safe-bottom) md:relative md:z-auto md:w-[45%] md:max-w-[54rem] md:shrink-0 md:p-2 md:ps-0">
    <CanvasSplit className="h-full max-w-none max-md:rounded-none max-md:border-none">
      <CanvasSplitDocument>
        {failed && <div className="flex flex-wrap items-center gap-2 p-3">
          <p role="alert" className="text-sm">{t("文件加载失败。")}</p>
          <Button variant="outline" size="sm" onClick={() => retry(n => n + 1)}>{t("重试")}</Button>
          {!loaded && <Button variant="ghost" size="sm" onClick={close}>{t("关闭工作区")}</Button>}
        </div>}
        {loaded?.group ? <Suspense fallback={<p className="p-3">{t("正在读取…")}</p>}>
          <Review scope={scope} file={loaded} close={close} />
        </Suspense> : loaded ? <Editor onSave={setLoaded} file={loaded} scope={scope} drafts={drafts} preview={preview} close={close} />
          : !failed && <span className="text-muted-foreground p-4 text-sm">{t("正在读取…")}</span>}
      </CanvasSplitDocument>
    </CanvasSplit>
  </section>
}

function Editor({ scope, file, drafts, preview: initialPreview, close, onSave }: Omit<Props, "file"> & { file: Artifact; onSave(file: Artifact): void }) {
  const t = useT()
  const aui = useAui()
  const [office] = useFeature("office")
  const [exporting, setExporting] = useState(false)
  const insert = useRef<HTMLInputElement>(null)
  const [enabled] = useFeature("work")
  const running = useAuiState(s => s.thread.isRunning || s.thread.isDisabled || s.thread.isLoading)
  const [draft, setDraft] = useState(() => drafts.get(file.id) ?? { version: file.version, text: versionOf(file, file.version).text })
  const [action, setAction] = useState<"copy" | "revise" | "selection" | "close" | "discard">()
  const [selection, setSelection] = useState<Revision>()
  const [name, setName] = useState("")
  const [request, setRequest] = useState("")
  const [preview, setPreview] = useState(!!initialPreview)
  const html = /\.html?$/i.test(file.name)
  const [error, setError] = useState<unknown>()
  const [note, setNote] = useState("")
  const [saving, setSaving] = useState(false)
  const lock = useRef(false)
  const { isCopied, copyToClipboard } = useCopyToClipboard()
  const current = versionOf(file, draft.version)
  const latest = file.version === draft.version
  const dirty = current.text !== draft.text
  const conflict = !!file.versions.at(-1)?.conflict
  function switchTo(version: number) {
    drafts.delete(file.id)
    setDraft({ version, text: versionOf(file, version).text })
    setAction(undefined)
    setSelection(undefined)
    setRequest("")
    setNote("")
    setError(undefined)
  }
  function edit(text: string) {
    setSelection(undefined)
    const next = { version: draft.version, text }
    if (text === current.text) drafts.delete(file.id)
    else drafts.set(file.id, next)
    setNote("")
    setDraft(next)
  }
  function exit() {
    if (saving) return
    if (dirty) setAction("close")
    else close()
  }
  async function commit(copy = false, restore = false) {
    if (lock.current) return
    lock.current = true
    setSaving(true)
    setError(undefined)
    const change: Change = copy ? {
      by: "user", name, text: draft.text, messageId: file.messageId, copiedFrom: { id: file.id, version: draft.version },
    } : {
      by: restore ? "restore" : "user", id: file.id, base: restore ? file.version : draft.version, text: draft.text,
      restoredFrom: restore ? draft.version : undefined,
    }
    try {
      const saved = await saveArtifact(scope, change)
      if (copy) {
        setNote(t("已另存为 {name}", { name: saved.name }))
        setName("")
      } else {
        drafts.delete(file.id)
        onSave(saved)
        setDraft({ version: saved.version, text: versionOf(saved, saved.version).text })
      }
      setAction(undefined)
    } catch (reason) { setError(reason) }
    finally { lock.current = false; setSaving(false) }
  }
  function revise() {
    if (!request.trim() || running || dirty || !enabled || lock.current || getAccountId() !== scope.account) return
    const item = aui.threads.item("main").getState()
    if ((item.remoteId ?? item.id) !== scope.threadId || aui.thread.getState().isRunning) return
    const revision = action === "selection" ? selection : undefined
    const runConfig = { custom: { mode: "work" } }
    grantRevision(runConfig, { ...refOf(file), version: draft.version }, revision)
    aui.thread.append({ role: "user", content: [{ type: "text", text: request.trim() }], runConfig,
      metadata: revision ? { custom: { partialRevision: true } } : undefined })
    setSelection(undefined)
    setRequest("")
    setNote(t("已提交修改要求。"))
    setAction(undefined)
  }
  async function addPicture(image?: File) {
    if (!image || lock.current) return
    lock.current = true
    setSaving(true)
    setError(undefined)
    try {
      const { insertPicture } = await import("./office/insert")
      const text = await insertPicture(image, draft.text)
      if (insert.current?.isConnected) {
        edit(text)
        setNote(t("图片已插入编辑稿末尾。"))
      }
    } catch (err) { setError(err) }
    finally { lock.current = false; setSaving(false) }
  }
  async function download() {
    try { await downloadDraft(file, draft.text); setError(undefined) }
    catch (error) { setError(error instanceof Error && error.message === codeCredential ? error : new Error("下载失败，请重试。")) }
  }
  async function pdf() {
    setError(undefined)
    try {
      const { printPdf } = await import("./pdf")
      await printPdf(draft.text, file.kind === "markdown")
    } catch { setError(new Error("无法打印，请重试。")) }
  }
  const message = error instanceof FileProblem && error.limit ? limitMessage(error.limit) :
    error ? localLabel(error instanceof Error ? error.message : storageError) : ""
  const confirm = action === "close" || action === "discard"
  return <div className="flex h-full min-h-0 flex-col" onKeyDown={e => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (action || selection) { setAction(undefined); setSelection(undefined); setRequest("") }
      else if (exporting) setExporting(false)
      else exit()
    }
  }}>
    <CanvasSplitHeader title={file.name} version={draft.version} saved={!dirty}
      onCopy={() => copyToClipboard(draft.text)} onClose={exit} />
    {exporting && office && !confirm ? <Suspense fallback={<p className="p-3">{t("正在读取…")}</p>}>
      <OfficePreview name={file.name} text={draft.text} back={() => setExporting(false)} draft={download} />
    </Suspense> : <>
    <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2 text-xs">
      <select className="bg-background h-8 max-w-full min-w-0 flex-1 truncate rounded-lg border px-2"
        aria-label={t("历史版本")} value={draft.version} disabled={saving || dirty} onChange={e => switchTo(Number(e.target.value))}>
        {file.versions.slice().reverse().map(v => <option key={v.version} value={v.version}>
          {t("版本 {n}", { n: v.version })} · {v.by === "model" ? t("模型生成") : v.restoredFrom
            ? t("恢复自版本 {n}", { n: v.restoredFrom }) : t("我的修改")}{v.base && v.by !== "restore" ? " · " + t("来自版本 {n}", { n: v.base }) : ""}
        </option>)}
      </select>
      {!latest && !dirty && <Button size="sm" variant="ghost" onClick={() => commit(false, true)} disabled={saving}>{t("恢复此版本")}</Button>}
      <Button size="sm" variant="ghost" disabled={action === "selection"} onClick={() => { setSelection(undefined); setPreview(!preview) }}>
        {t(preview ? html ? "源码" : "编辑" : "预览")}
      </Button>
      <Button size="sm" variant="ghost" disabled={saving} onClick={() => setAction("copy")}>{t("另存为")}</Button>
    </div>
    {scope.temporary && <p className="text-muted-foreground px-4 pt-2 text-xs">{t("临时文件")}</p>}
    {(conflict || !latest && dirty) && <p role="status" className="px-4 pt-2 text-sm">
      {t(conflict ? "已保留两份修改，请在历史版本中核对。" : "有新版本，当前编辑稿已保留。")}
    </p>}
    {!latest && !dirty && <button type="button" className="text-muted-foreground self-start px-4 pt-2 text-sm underline"
      onClick={() => switchTo(file.version)}>{t("加载最新版本")} · v{file.version}</button>}
    <CanvasSplitBody className="relative min-h-12">
      {preview && html ? <Suspense fallback={<p>{t("正在读取…")}</p>}>
        <HtmlPreview path={file.name} files={draft.text} />
      </Suspense> : preview ? <article className="text-sm leading-relaxed wrap-anywhere">
        {file.kind === "markdown" ? <TextMessagePartProvider text={draft.text} isRunning={false}><MarkdownText /></TextMessagePartProvider>
          : file.kind === "csv" ? <Suspense fallback={null}><SheetPreview text={draft.text} /></Suspense>
          : <pre className="font-mono wrap-anywhere whitespace-pre-wrap">{draft.text}</pre>}
      </article> : <textarea className="min-h-0 w-full flex-1 resize-none bg-transparent font-mono text-sm leading-relaxed outline-none"
        spellCheck={false} aria-label={t("编辑稿")} disabled={saving} value={draft.text.replace(/\r\n?/g, "\n")} onChange={e => edit(e.target.value)}
        readOnly={action === "selection"} ref={field => {
          if (!field || action || dirty || !enabled) return
          const select = () => {
            const { selectionStart, selectionEnd } = field
            setSelection(selectionEnd > selectionStart ? selectRange(current.text, selectionStart, selectionEnd) : undefined)
          }
          field.addEventListener("selectionchange", select)
          return () => field.removeEventListener("selectionchange", select)
        }} />}
      {!action && selection && !dirty && enabled && !running && <Button size="sm"
        className="absolute right-4 bottom-4 rounded-full shadow-md" onMouseDown={e => e.preventDefault()}
        onClick={() => setAction("selection")}>{t("要求修改这里")}</Button>}
    </CanvasSplitBody>
    <div className="space-y-2 border-t p-3 text-sm">
      {message && <p role="alert" className="text-destructive wrap-anywhere">{message}</p>}
      {(isCopied || note) && <p role="status" className="text-muted-foreground wrap-anywhere">{isCopied ? t("已复制") : note}</p>}
      {confirm ? <>
        <p>{t("还有修改未保存。")}</p>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => setAction(undefined)}>{t("继续编辑")}</Button>
          <Button size="sm" variant="destructive" onClick={() => {
            switchTo(draft.version)
            if (action === "close") close()
          }}>{t("放弃修改")}</Button>
        </div>
      </> : action === "copy" || action === "revise" || action === "selection" ? <form className="flex flex-wrap gap-2"
        onSubmit={e => { e.preventDefault(); if (action === "copy") void commit(true); else revise() }}>
        {action === "selection" && <blockquote id="revision-selection" className="text-muted-foreground w-full truncate border-s-2 ps-2">{selection?.text}</blockquote>}
        {action === "copy" ? <Input aria-label={t("文件名")} autoFocus placeholder={t("文件名")} value={name} onChange={e => setName(e.target.value)} />
          : <Input aria-label={t("需要怎样修改？")} aria-describedby={action === "selection" ? "revision-selection" : undefined}
            autoFocus placeholder={t("需要怎样修改？")} value={request} onChange={e => setRequest(e.target.value)} />}
        <Button type="submit" size="sm" disabled={saving || (action === "copy" ? !name.trim() : !request.trim() || running || dirty)}>
          {t(action === "copy" ? "另存副本" : "发送修改要求")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => {
          setAction(undefined); setSelection(undefined); setRequest("")
        }}>{t("取消")}</Button>
      </form> : <div className="flex flex-wrap items-center gap-1">
        {dirty ? <>
          <Button size="sm" disabled={saving} onClick={() => commit()}>{t("保存修改")}</Button>
          <Button size="sm" disabled={saving} variant="ghost" onClick={() => setAction("discard")}>{t("放弃修改")}</Button>
        </> : enabled && <Button size="sm" variant="outline" disabled={running} onClick={() => setAction("revise")}>{t("请模型修改")}</Button>}
        {office && file.kind === "markdown" && <>
          <input ref={insert} type="file" className="hidden" aria-label={t("本机图片")} accept="image/png,image/jpeg"
            onChange={e => { void addPicture(e.target.files?.[0]); e.target.value = "" }} />
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => insert.current?.click()}>{t("添加本机图片")}</Button>
        </>}
        {office && file.kind !== "code" && <Button size="sm" variant="outline" disabled={saving} onClick={() => {
          setError(undefined)
          setExporting(true)
        }}>{t("导出为…")}</Button>}
        <div className="ms-auto flex items-center">
          <Button size="sm" variant="ghost" onClick={download}>{t("下载编辑稿")}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t("下载")} />}>
              <ChevronDownIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={download}>{t("下载编辑稿")}</DropdownMenuItem>
              <DropdownMenuItem onClick={async () => {
                setError(undefined)
                try {
                  const key = getSession()?.apiKey
                  const { downloadOffline } = await import("@/features/share/offline")
                  await downloadOffline(file.name, current.text, file.kind, key)
                } catch { setError(new Error("下载失败，请重试。")) }
              }}>{t("导出离线文件")}</DropdownMenuItem>
              {(file.kind === "markdown" || file.kind === "text") && <>
                <DropdownMenuItem onClick={pdf}>PDF</DropdownMenuItem>
                <p className="text-muted-foreground p-1.5 text-xs">{t("在系统打印对话框中选择“另存为 PDF”。")}</p>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>}
    </div>
    </>}
  </div>
}
