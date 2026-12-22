import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useAui } from "@assistant-ui/react"
import { CanvasSplitHeader } from "@/components/assistant-ui/elements/canvas-split"
import { ContextConfirm } from "@/components/layout/context-confirm"
import { unavailable } from "@/features/runner/fallback"
import { Button } from "@/components/ui/button"
import { downloadBlob } from "@/features/export/use-export-markdown"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { localLabel, useT } from "@/i18n"
import { ownsSavedKey } from "@/features/auth/auth-store"
import { getAccountId, getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import { folderGrant, writable, writeFolder } from "@/features/workspace-folder/folder"
import { useFeature } from "@/lib/chat-options"
import { generation, listen } from "../store"
import { codeCredential, downloadDraft } from "../download"
import type { Artifact, FileDecision, FileScope } from "../types"
import { bundle, chosenText, decide, groupFiles, stale } from "./changes"
import { tree } from "./diff"
import { FileTree } from "./file-tree"
import { ReviewableDiff } from "./reviewable-diff"

const CodeRunner = lazy(() => import("@/components/assistant-ui/elements/code-runner").catch(unavailable))

export function Preview({ path, files }: { path: string; files: Artifact[] | string }) {
  const t = useT()
  const [result, setResult] = useState<{ path: string; files: Artifact[] | string; content: string }>()
  useEffect(() => {
    let live = true
    import("./preview").then(({ staticDocument }) => {
      if (!live) return
      const content = staticDocument(path, typeof files === "string"
        ? new Map([[path, files]]) : new Map(files.map(f => [f.name, chosenText(f)])))
      setResult({ path, files, content: redactCredentials(content, getSession()?.apiKey) })
    }).catch(() => { if (live) setResult({ path, files, content: "" }) })
    return () => { live = false }
  }, [path, files])
  if (result?.files !== files || result.path !== path) return <div role="status">{t("正在加载…")}</div>
  if (!result.content) return <p role="alert">{t("预览失败，请检查 HTML 和 CSS。")}</p>
  return <iframe title={t("静态预览")} sandbox="" referrerPolicy="no-referrer" srcDoc={result.content}
    className="min-h-0 w-full flex-1 rounded-xl border bg-white" />
}

export default function Review({ file, scope, close }: { file: Artifact; scope: FileScope; close(): void }) {
  const t = useT()
  const aui = useAui()
  const [runCode] = useFeature("runCode")
  const [files, setFiles] = useState<Artifact[]>([])
  const [grant, setGrant] = useState<Awaited<ReturnType<typeof folderGrant>>>()
  const [results, setResults] = useState<Awaited<ReturnType<typeof writeFolder>>>([])
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [path, setPath] = useState(file.name)
  const [page, setPage] = useState("")
  const [diffPage, setDiffPage] = useState(0)
  const [view, setView] = useState<"diff" | "text" | "preview">("diff")
  const [failed, setFailed] = useState("")
  const [retry, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const rev = useSyncExternalStore(listen, generation)
  const { account, threadId, temporary } = scope
  const { isCopied, copyToClipboard } = useCopyToClipboard()
  useEffect(() => {
    let live = true
    const scope = { account, threadId, temporary }
    Promise.all([groupFiles(scope, file.group!), window.showDirectoryPicker && folderGrant(scope, file.group!)]).then(([next, access]) => {
      if (live) { setFiles(next); setGrant(access) }
    }, () => { if (live) setFailed("文件加载失败。") })
    return () => { live = false }
  }, [account, threadId, temporary, rev, retry, file.group])
  const { nodes, changes } = useMemo(() => tree(files, path, diffPage), [files, path, diffPage])
  const change = changes.get(path)
  const current = files.find(f => f.name === path)
  const outdated = files.some(f => f.review!.base !== f.version)
  const html = files.filter(f => /\.html?$/i.test(f.name))
  const selected = page || html[0]?.name
  const chosen = current && !outdated ? chosenText(current) : ""
  const kept = files.filter(f => f.review?.decision === "kept")
  const totals = Array.from(changes.values())
  async function perform(action: () => Promise<void>) {
    if (locked.current || outdated) return
    locked.current = true
    setBusy(true)
    setFailed("")
    setResults([])
    try { await action() }
    catch (error) { setFailed(error instanceof Error && (error.message === stale || error.message === codeCredential) ? error.message : "下载失败，请重试。") }
    finally { locked.current = false; setBusy(false) }
  }
  function decideFile(decision: FileDecision) {
    if (!current) return
    void perform(async () => {
      const next = await decide(scope, current, decision).catch(() => { throw new Error(stale) })
      setFiles(group => group.map(f => f.id === next.id ? next : f))
    })
  }
  async function verified() {
    const latest = await groupFiles(scope, file.group!)
    if (files.length !== latest.length || files.some(f => !latest.some(item => item.id === f.id && item.version === f.version &&
      item.name === f.name && item.review?.decision === f.review?.decision && item.review?.revision === f.review?.revision))) throw new Error(stale)
    return latest
  }
  async function download(all: boolean) {
    const latest = await verified()
    const archive = await bundle(latest, !all)
    if (account === getAccountId()) downloadBlob(archive, t(all ? "代码副本" : "已接受的修改") + ".zip")
  }
  async function downloadPatch() {
    const { patch } = await import("./patch")
    const latest = await verified()
    const parts = latest.filter(f => f.review?.decision === "kept").map(f => patch(f.name, f.versions[0].text, chosenText(f)))
    const key = getSession()?.apiKey
    if (parts.some(part => redactCredentials(part, key) !== part)) return setFailed("补丁包含密钥，已取消下载。")
    if (getAccountId() === account) downloadBlob(new Blob(parts, { type: "text/plain" }), "changes.patch")
  }
  async function write() {
    const session = getSession()
    function active() {
      if (!mounted.current || getSession() !== session || session?.accountId !== account || !ownsSavedKey(session)) return false
      const item = aui.threads.item("main").getState()
      return (item.remoteId ?? item.id) === threadId
    }
    if (!grant || !active()) { setFailed(stale); return }
    try {
      if (await grant.root.requestPermission({ mode: "readwrite" }) !== "granted") {
        setFailed("未取得文件夹写入权限。")
        return
      }
    } catch { setFailed("未取得文件夹写入权限。"); return }
    const latest = await verified()
    setResults(await writeFolder(scope, grant, latest, active))
  }
  return <div className="flex h-full min-h-0 flex-col" onKeyDown={e => {
    if (e.key === "Escape") {
      if (view === "preview") setView("diff")
      else close()
    }
  }}>
    <CanvasSplitHeader title={path} version={current?.version ?? file.version} saved="copy"
      onClose={close} onCopy={current && !outdated ? () => copyToClipboard(chosen) : undefined} />
    <div className="flex flex-wrap items-center gap-1 px-3 py-2 text-sm">
      <Button size="sm" variant={view === "diff" ? "secondary" : "ghost"} onClick={() => setView("diff")}>{t("显示差异")}</Button>
      <Button size="sm" variant={view === "text" ? "secondary" : "ghost"} onClick={() => setView("text")}>{t("当前副本")}</Button>
      {!!html.length && <Button size="sm" variant={view === "preview" ? "secondary" : "ghost"} disabled={outdated}
        onClick={() => setView("preview")}>{t("静态预览")}</Button>}
    </div>
    {runCode && current && !outdated && view !== "preview" && /\.(py|js)$/i.test(path)
      ? <div className="min-h-0 max-h-[36dvh] overflow-y-auto px-3 pb-2"><Suspense>
        <ContextConfirm key={current.id + ":" + current.review!.revision}>
          <CodeRunner language={/\.py$/i.test(path) ? "python" : "javascript"} code={chosen} file />
        </ContextConfirm>
      </Suspense></div>
      : <p className="text-muted-foreground px-4 pb-2 text-xs">{t("代码和测试均未运行。")}</p>}
    {isCopied && <span className="text-muted-foreground px-4 pb-2 text-xs">{t("已复制")}</span>}
    {(failed || outdated) && <div className="flex items-center gap-2 px-4 pb-2 text-sm">
      <p role="alert">{localLabel(outdated ? stale : failed)}</p>
      {!outdated && <Button size="sm" variant="outline" onClick={() => { refresh(i => i + 1); setFailed("") }}>{t("重试")}</Button>}
    </div>}
    {view === "preview" ? <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-2">
      <p className="text-muted-foreground text-xs">{t("仅显示已接受的修改，脚本和外部资源已禁用。")}</p>
      {html.length > 1 && <select aria-label={t("预览页面")} value={selected} onChange={e => setPage(e.target.value)}>
        {html.map(file => <option key={file.id} value={file.name}>{file.name}</option>)}
      </select>}
      {selected && !outdated && <Preview path={selected} files={files} />}
    </div> : <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3">
      <FileTree nodes={nodes} selected={path} className="max-h-[28dvh] max-w-none overflow-y-auto" onChoose={next => {
        setPath(next)
        setDiffPage(0)
        setFailed("")
        if (/\.html?$/i.test(next)) setPage(next)
      }} totalAdditions={totals.reduce((n, d) => n + d.additions, 0)} totalDeletions={totals.reduce((n, d) => n + d.deletions, 0)} />
      {current && view === "diff" && change ? <>
        {change.pages > 1 && <div className="flex flex-wrap items-center justify-between gap-1 text-sm" aria-live="polite">
          <Button size="sm" variant="outline" disabled={diffPage === 0} onClick={() => setDiffPage(diffPage - 1)}>{t("上一页")}</Button>
          {t("第 {page} 页 · 共 {count} 页", { page: diffPage + 1, count: change.pages })}
          <Button size="sm" variant="outline" disabled={diffPage + 1 >= change.pages} onClick={() => setDiffPage(diffPage + 1)}>{t("下一页")}</Button>
        </div>}
        <div inert={busy || outdated}>
          <ReviewableDiff filename={current.name} className="max-w-none"
            totals={{ kept: kept.length, all: changes.size, pending: nodes.filter(n => n.decision === "pending").length }} hunks={[
            { id: current.id, range: change.range, lines: change.lines, decision: current.review!.decision },
          ]} onKeep={() => decideFile("kept")} onDiscard={() => decideFile("discarded")} onUndo={() => decideFile("pending")} />
        </div>
      </> : <pre className="overflow-x-auto rounded-xl border p-4 font-mono text-xs leading-relaxed">{chosen}</pre>}
    </div>}
    {!!results.length && <div role="status" className="max-h-24 overflow-y-auto px-3 py-1 text-sm wrap-anywhere">
      {results.map(result => <p key={result.name}>{result.name} · {t(result.status)}</p>)}
    </div>}
    <div className="flex flex-wrap gap-1 border-t p-3">
      <Button size="sm" variant="outline" disabled={!current || outdated || busy} onClick={() => current && perform(() => downloadDraft(current, chosen))}>
        {t("下载当前文件")}
      </Button>
      <Button size="sm" variant="ghost" disabled={!current || outdated || busy} onClick={() => perform(() => download(true))}>{t("下载全部副本")}</Button>
      <Button size="sm" variant="outline" disabled={!kept.length || outdated || busy} onClick={() => perform(downloadPatch)}>{t("下载补丁")}</Button>
      {grant && kept.some(f => writable(grant, f)) && <Button size="sm" disabled={outdated || busy}
        onClick={() => perform(write)}>{t("写回文件夹")}</Button>}
      <Button size="sm" disabled={!kept.length || outdated || busy} onClick={() => perform(() => download(false))}>{t("下载已接受的修改")}</Button>
    </div>
  </div>
}
