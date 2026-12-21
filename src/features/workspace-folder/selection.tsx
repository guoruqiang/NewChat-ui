import { XIcon } from "lucide-react"
import { countLabel, localLabel, useT } from "@/i18n"
import type { useFolder } from "./entry"
import ReviewDialog from "./review-dialog"

export default function FolderSelection({ busy, error, folder, clear, reviewing, closeReview }: ReturnType<typeof useFolder>) {
  const t = useT()
  return <>
    {error && <p role="alert" className="px-3 py-1 text-sm">{localLabel(error)}</p>}
    <div className="contents" aria-live="polite">
      {busy && <span className="px-3 py-1 text-sm">{t("正在读取文件夹…")}</span>}
      {folder && <div className="flex items-start gap-2 px-3 py-1 text-sm">
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer wrap-anywhere">
            {folder.name} · {countLabel(folder.files.length, "1 个文件", "{n} 个文件")} · {t("仅本轮按需读取")}
            {" · " + t(folder.instructions !== undefined ? "已读取 AGENTS.md" : "未读取 AGENTS.md")}
            {!folder.root ? " · " + t("此浏览器只能读取，修改请下载") :
              folder.files.some(f => f.original) && " · " + t("接受后可手动写回")}
            {!!folder.skipped.length && " · " + countLabel(folder.skipped.length, "跳过 1 项", "跳过 {n} 项")}
          </summary>
          <div className="text-muted-foreground max-h-36 overflow-y-auto wrap-anywhere">
            {folder.files.map(f => <p key={f.name}>{f.name}</p>)}
            {!!folder.skipped.length && <p>{t("已跳过超限、重名、敏感或无法读取的文件")}</p>}
            {folder.skipped.map((name, i) => <p key={i}>{name}</p>)}
          </div>
        </details>
        <button type="button" aria-label={t("移除文件夹")} className="rounded-full p-1 hover:bg-accent" onClick={clear}><XIcon className="size-4" /></button>
      </div>}
    </div>
    {reviewing && <ReviewDialog close={closeReview} />}
  </>
}
