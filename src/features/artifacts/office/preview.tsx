import { useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { downloadBlob } from "@/features/export/use-export-markdown"
import { useT, localLabel } from "@/i18n"
import { slides } from "./slides"
import { exportError, invalidCsv, invalidImage, largeError, parseCsv, parseReport, type Block, type Format } from "./content"

function failure(error: unknown) {
  return error instanceof Error && [invalidCsv, invalidImage, largeError, "请先填写内容。"].includes(error.message) ? error.message : exportError
}

function Table({ rows }: { rows: string[][] }) {
  const t = useT()
  return <div className="max-w-full overflow-auto">
    {(rows.length > 100 || rows.some(r => r.length > 30)) &&
      <p className="mb-1 text-xs">{t("仅预览前 {rows} 行、{cols} 列。", { rows: 100, cols: 30 })}</p>}
    <table className="w-full border-collapse text-start text-xs">
      <tbody>{rows.slice(0, 100).map((row, n) => <tr key={n} className="even:bg-muted/40">
        {row.slice(0, 30).map((cell, i) => n === 0
          ? <th key={i} scope="col" className="bg-muted min-w-20 border p-2 text-start wrap-anywhere">{cell}</th>
          : <td key={i} className="max-w-64 min-w-20 border p-2 align-top wrap-anywhere whitespace-pre-wrap">{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}

function Line({ block }: { block: Block }) {
  switch (block.type) {
    case "table": return <Table rows={block.rows} />
    case "heading": return <h3 className={block.level === 1 ? "text-lg font-semibold" : "font-semibold"}>{block.text}</h3>
    case "item": return <p className="ps-2">• {block.text}</p>
    case "source": return <p className="text-muted-foreground text-xs">{block.text}</p>
    case "paragraph": return <p>{block.text}</p>
    case "image": return <img className="mx-auto max-h-52 max-w-full object-contain" alt={block.label} src={"data:image/" + block.ext + ";base64," + block.data} />
  }
}

export function SheetPreview({ text }: { text: string }) {
  const { pages, reason } = outline("xlsx", text)
  const block = pages?.[0]?.[0]
  return block?.type === "table" ? <Table rows={block.rows} /> : <p role="alert">{localLabel(reason ?? exportError)}</p>
}

function outline(format: Format, text: string) {
  try {
    if (format === "xlsx") return { pages: [[{ type: "table" as const, rows: parseCsv(text) }]] }
    if (format === "docx") return { pages: parseReport(text).map(p => p.blocks) }
    return { pages: slides(text).map(p => [...p.title ? [{ type: "heading" as const, level: 1, text: p.title }] : [], ...p.items.map(i => i.block)]) }
  } catch (error) { return { reason: failure(error) } }
}

type ExportProps = { text: string; name: string; back(): void; draft(): void }
export default function OfficePreview({ text, name, back, draft }: ExportProps) {
  const t = useT()
  const csv = /\.csv$/i.test(name)
  const [format, select] = useState<Format>(() => csv ? "xlsx" : /\.slides\.md$/i.test(name) ? "pptx" : "docx")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const lock = useRef(false)
  const lifecycle = useRef<HTMLDivElement>(null)
  const { pages, reason } = useMemo(() => outline(format, text), [format, text])
  async function generate() {
    if (lock.current || !pages) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      const { officeFile } = await import("./generate")
      const result = await officeFile(format, text, name)
      if (lifecycle.current?.isConnected) downloadBlob(result, result.name)
    } catch (err) { setError(failure(err)) }
    finally { lock.current = false; setBusy(false) }
  }
  return <div ref={lifecycle} className="flex min-h-0 flex-1 flex-col text-sm">
    <div className="flex flex-wrap items-center gap-2 border-b p-3">
      <select aria-label={t("办公格式")} disabled={busy} className="bg-background h-8 min-w-0 flex-1 rounded-lg border px-2 text-sm" value={format}
        onChange={e => { select(e.target.value as Format); setError("") }}>
        {csv ? <option value="xlsx">{t("工作簿")} · XLSX</option> : <>
          <option value="docx">{t("报告文档")} · DOCX</option>
          <option value="pptx">{t("演示文稿")} · PPTX</option>
        </>}
      </select>
      <Button size="sm" variant="ghost" onClick={back}>{t("返回编辑")}</Button>
    </div>
    <div aria-label={t("结构预览")} role="region" className="bg-muted/30 min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      {format === "pptx" && <p className="text-muted-foreground text-xs">{t("按单独一行的 --- 分页，长内容会自动续页。")}</p>}
      {pages?.map((page, n) => <article key={n} className="bg-background space-y-2 rounded-xl border p-4 text-sm leading-relaxed wrap-anywhere">
        {page.map((block, i) => <Line key={i} block={block} />)}
        {format === "pptx" && <p className="text-muted-foreground pt-2 text-xs">{t("第 {page} 页 · 共 {count} 页", { page: n + 1, count: pages.length })}</p>}
      </article>)}
    </div>
    <div className="flex flex-wrap items-center gap-1 border-t p-3">
      {(reason || error) && <p role="alert" className="text-destructive w-full pb-1">{localLabel(reason || error)}</p>}
      {pages && <Button size="sm" onClick={generate} disabled={busy}>{busy ? t("正在生成文件…") :
        error ? t("重新导出") : t("下载 {format} 文件", { format: format.toUpperCase() })}</Button>}
      <Button className="ms-auto" size="sm" variant="ghost" onClick={draft}>{t("下载编辑稿")}</Button>
    </div>
  </div>
}
