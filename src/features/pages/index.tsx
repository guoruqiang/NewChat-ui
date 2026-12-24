import { savedImage } from "@/lib/image-data"
import { useState } from "react"
import { useAui } from "@assistant-ui/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useT, localLabel } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { useFeature } from "@/lib/chat-options"
import { redactCredentials } from "@/runtime/tasks/redact"
import { branchText, downloadBlob } from "@/features/export/use-export-markdown"
import { emptyBlock, toBlocks, toMarkdown } from "./blocks"
import { nextUpdated, validPageImage, usePages, type Block, type Page } from "./store"
import Editor from "./editor"

type Props = { account: string; pageId?: string; answerId?: string; open(id: string): void; close(): void }

export default function Pages({ account, pageId, answerId, open, close }: Props) {
  const t = useT()
  const aui = useAui()
  const { pages, failed, change } = usePages(account)
  const [imageError, setImageError] = useState(false)
  const [removing, remove] = useState(false)
  const page = pages?.find(p => p.id === pageId)
  const error = imageError ? <p role="alert">{t("无法读取原图。")}</p> : failed && <p role="alert" className="text-destructive text-sm">{t(failed === "changed" ? "页面已更改，请重新操作。" : "本机记录保存失败，请检查浏览器存储权限和剩余空间。")}</p>
  const untitled = t("未命名页面")
  async function add(selected?: Page) {
    const blocks: Block[] = []
    if (answerId !== undefined) {
      const answer = branchText(aui).findLast(m => m.message.role === "assistant" && (!answerId || m.message.id === answerId))
      const { remoteId, custom } = aui.threads.item("main").getState()
      if (!answer || !remoteId || custom?.locked) return
      const source = { threadId: remoteId, messageId: answer.message.id }
      blocks.push(...toBlocks(answer.body, source))
      for (const part of answer.message.content) {
        if (part.type === "image" && savedImage.test(part.image)) {
          let image = part.image
          if (!validPageImage(image)) {
            try { image = await (await import("@/lib/image-canvas")).rasterize(image) }
            catch { setImageError(true); return }
          }
          blocks.push({ type: "image", id: crypto.randomUUID(), image, text: t("图片"), source })
        }
      }
    } else blocks.push(emptyBlock())
    const id = selected ? selected.id : crypto.randomUUID()
    const updated = nextUpdated(selected)
    if (await change(list => selected ? list.map(p => p.id === id
      ? { ...selected, updated, blocks: [...selected.blocks, ...blocks] } : p)
      : [{ id, title: untitled, blocks, updated }, ...list], selected, false)) open(id)
  }
  const list = <div className="grid min-w-0 gap-2">
    {pages && <Button className="w-fit rounded-full" onClick={() => void add()}>{t("新建页面")}</Button>}
    {pages?.map(p => <Button key={p.id} variant="ghost" className="h-10 w-full min-w-0 justify-start rounded-xl font-normal"
      onClick={() => answerId === undefined ? open(p.id) : void add(p)}><span className="truncate">{p.title || untitled}</span></Button>)}
  </div>
  if (answerId !== undefined) return <Dialog open onOpenChange={value => !value && close()}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogTitle>{t("添加到页面")}</DialogTitle>
      {error}
      {branchText(aui).some(m => m.message.role === "assistant" && (!answerId || m.message.id === answerId))
        ? list : <p>{t("请先等待一条回答。")}</p>}
    </DialogContent>
  </Dialog>
  function edit(patch: Partial<Pick<Page, "title" | "blocks">>) {
    if (!page) return
    const updated = nextUpdated(page)
    void change(list => list.map(p => p.id === pageId ? { ...page, ...patch, updated } : p), page)
  }
  return <section aria-label={t("页面")} className="h-full overflow-y-auto bg-white px-4 pt-16 pb-12 dark:bg-black">
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Button variant="ghost" onClick={() => { remove(false); if (page) open(""); else close() }}>
          {t(page ? "返回页面列表" : "返回对话")}
        </Button>
        {page && <>
          <PageExport page={page} />
          {removing ? <>
            <Button variant="ghost" onClick={() => remove(false)}>{t("取消")}</Button>
            <Button variant="destructive" onClick={async () => {
              if (await change(list => list.filter(p => p.id !== page.id), page, false)) { remove(false); open("") }
            }}>{t("确认删除")}</Button>
          </> : <Button variant="ghost" onClick={() => remove(true)}>{t("删除页面")}</Button>}
        </>}
      </div>
      {error}
      {page ? <>
        <input className="w-full bg-transparent text-2xl leading-8 font-semibold outline-none"
          aria-label={t("页面标题")} value={page.title} placeholder={untitled} onFocus={e => e.target.select()}
          onBlur={() => { if (!page.title.trim()) edit({ title: untitled }) }} onChange={e => edit({ title: e.target.value })} />
        <Editor key={page.id} blocks={page.blocks} update={blocks => edit({ blocks })} />
      </> : <><h1 className="text-2xl leading-7">{t("页面")}</h1>{list}</>}
    </div>
  </section>
}

function PageExport({ page }: { page: Page }) {
  const t = useT()
  const [office] = useFeature("office")
  const [error, setError] = useState("")
  async function download(format: "md" | "docx" | "pdf" | "html") {
    setError("")
    const key = getSession()!.apiKey
    const title = redactCredentials(page.title || t("未命名页面"), key)
    const name = title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
    try {
      const blocks = format !== "docx" ? page.blocks : await Promise.all(page.blocks.map(async block => {
        if (block.type !== "image" || !block.image.startsWith("data:image/webp")) return block
        const image = new Image()
        image.src = block.image
        await image.decode()
        const canvas = document.createElement("canvas")
        canvas.width = image.width
        canvas.height = image.height
        canvas.getContext("2d")!.drawImage(image, 0, 0)
        return { ...block, image: canvas.toDataURL("image/png") }
      }))
      const body = redactCredentials(toMarkdown(blocks), key)
      if (format === "html") return await (await import("@/features/share/offline")).downloadOffline(title, body, "markdown", key)
      const text = "# " + title + "\n\n" + body
      if (format === "pdf") return await (await import("@/features/artifacts/pdf")).printPdf(text, true)
      const blob = format === "docx" ?
        await (await import("@/features/artifacts/office/generate")).officeFile("docx", text, name + ".md") :
        new Blob([text], { type: "text/markdown;charset=utf-8" })
      downloadBlob(blob, name + "." + format)
    } catch (error) {
      setError(format === "docx" && error instanceof Error ? localLabel(error.message) : t("导出失败，请检查浏览器存储权限。"))
    }
  }
  return <div className="ms-auto">
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>{t("导出为…")}</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => void download("md")}>Markdown</DropdownMenuItem>
        {office && <DropdownMenuItem onClick={() => void download("docx")}>DOCX</DropdownMenuItem>}
        <DropdownMenuItem onClick={() => void download("pdf")}>PDF</DropdownMenuItem>
        <DropdownMenuItem onClick={() => void download("html")}>{t("导出离线文件")}</DropdownMenuItem>
        <p className="text-muted-foreground max-w-56 p-1.5 text-xs">{t("在系统打印对话框中选择“另存为 PDF”。")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
    {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
  </div>
}
