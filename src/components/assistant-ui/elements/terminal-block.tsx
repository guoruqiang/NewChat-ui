import { CheckIcon, CopyIcon, XIcon } from "lucide-react"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { useT } from "@/i18n"
import { cn } from "@/lib/utils"
import type { RunResult } from "@/features/runner/result"
import { ghostButton, mono, paper } from "./surfaces"

export default function TerminalBlock({ result }: { result: RunResult }) {
  const t = useT()
  const { isCopied, copyToClipboard } = useCopyToClipboard()
  const { exitCode, ms, stdout, stderr, truncated } = result
  const failed = exitCode !== 0
  const output = [stdout, stderr].filter(Boolean)
  const visibleCount = output.length
  return <div className={cn(paper, "w-full overflow-hidden rounded-2xl font-mono text-xs")}
    data-slot="terminal-block" data-state={failed ? "failed" : "done"}>
    <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-1.5">
      <span className="text-foreground/90 min-w-0 break-words">{t("运行结果")}</span>
      <div className="flex shrink-0 items-center gap-1">
        {failed ? <XIcon className="size-3 text-red-600 dark:text-red-400" /> : <CheckIcon className="size-3 text-emerald-500" />}
        <span className={cn(mono, failed ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
          {exitCode === null ? t("运行超时") : t("退出码 {code}", { code: exitCode })}
        </span>
        <span className={cn(mono, "text-muted-foreground")}>{ms < 1000 ? ms + "ms" : Math.round(ms / 100) / 10 + "s"}</span>
        {visibleCount > 0 && <button type="button" aria-label={t(isCopied ? "已复制" : "复制输出")} className={cn(ghostButton, "size-6")}
          onClick={() => copyToClipboard(output.join(stdout.endsWith("\n") ? "" : "\n"))}>
          {isCopied ? <CheckIcon className="size-3.5 text-emerald-500" /> : <CopyIcon className="size-3.5" />}
        </button>}
      </div>
    </div>
    <div className="text-muted-foreground flex max-h-56 flex-col gap-1 overflow-auto px-4 pt-1 pb-3.5 whitespace-pre-wrap wrap-anywhere">
      {stdout && <div role="group" aria-label={t("标准输出")} className="text-foreground/90" data-stream="stdout">{stdout}</div>}
      {stderr && <div role="group" aria-label={t("标准错误")} className="text-red-600 dark:text-red-400" data-stream="stderr">{stderr}</div>}
      {!visibleCount && <span>{t("无输出")}</span>}
    </div>
    {truncated && <p className={cn(mono, "text-muted-foreground px-4 pb-3")}>{t("输出已截断")}</p>}
  </div>
}
