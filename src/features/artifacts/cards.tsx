import { useEffect, useState, useSyncExternalStore } from "react"
import { useAuiState } from "@assistant-ui/react"
import { ArtifactCard } from "@/components/assistant-ui/elements/artifact-card"
import { useOpenFile } from "@/components/layout/artifact-context"
import { getAccountId } from "@/lib/api/session"
import { useT } from "@/i18n"
import { forThread, generation, listen, loadArtifact } from "./store"
import { codeCredential, downloadDraft } from "./download"
import { refOf, versionOf, type ArtifactRef } from "./types"

export function ArtifactCards({ files, temporary, code, indexed }: { files: ArtifactRef[]; temporary?: boolean; code?: boolean; indexed?: boolean }) {
  const t = useT()
  const open = useOpenFile()
  const threadId = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.remoteId ?? s.threads.mainThreadId)
  const account = getAccountId()
  const [updates, setUpdates] = useState<ArtifactRef[]>([])
  const [failed, setFailed] = useState<ArtifactRef | typeof codeCredential>()
  const generationId = useSyncExternalStore(listen, generation)
  useEffect(() => {
    if (!account || indexed) return
    let live = true
    forThread({ account, threadId, temporary }).then(values => {
      if (live) setUpdates(values.map(refOf))
    }, () => {})
    return () => { live = false }
  }, [threadId, account, temporary, generationId, indexed])
  async function download(file: ArtifactRef) {
    if (!account) return
    try {
      const data = await loadArtifact({ account, threadId, temporary }, file.id)
      const text = data.review ? (await import("./code/changes")).chosenText(data) : versionOf(data, file.version).text
      await downloadDraft(data, text)
      setFailed(undefined)
    } catch (error) { setFailed(error instanceof Error && error.message === codeCredential ? codeCredential : file) }
  }
  return <div className="flex flex-wrap gap-2">
    {files.map(ref => {
      const file = updates.find(f => f.id === ref.id && f.version > ref.version) ?? ref
      const kind = file.kind === "code" ? t("代码") : file.kind === "text" ? t("纯文本") : file.kind === "csv" ? "CSV" : "Markdown"
      return <ArtifactCard key={ref.id} title={file.name} meta={code ? t("查看文件修改") : kind + " · " + t("版本 {n}", { n: file.version })}
        onOpen={() => open({ threadId, file })} onDownload={() => download(file)} />
    })}
    {failed === codeCredential ? <p role="alert" className="text-destructive text-sm">{t(codeCredential)}</p> : failed && <p role="alert" className="text-destructive text-sm">{t("下载失败，请重试。")}
      <button type="button" className="underline" onClick={() => download(failed)}>{t("重试")}</button></p>}
  </div>
}
