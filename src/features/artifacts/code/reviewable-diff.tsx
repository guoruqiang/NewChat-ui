import { countLabel, useT } from "@/i18n"
import type { FileDecision } from "../types"
import type { ComponentProps } from "react";
import { CheckIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { codeScroll, codeSurface, inkButton, mono, paper } from "@/components/assistant-ui/elements/surfaces";
export type DiffKind = "context" | "added" | "removed";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export type HunkDecision = FileDecision;

export interface DiffHunk {
  id: string;
  range: string;
  decision: HunkDecision;
  lines: readonly DiffLine[];
}

const GUTTER = { context: "", added: "+", removed: "−" } as const;

export function ReviewableDiff({
  filename,
  hunks,
  totals,
  onKeep,
  onDiscard,
  onUndo,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "filename" | "hunks" | "onKeep" | "onDiscard" | "onUndo"
> & {
  filename: string;
  hunks: readonly DiffHunk[];
  totals: { kept: number; pending: number; all: number };
  onKeep?: (id: string) => void;
  onDiscard?: (id: string) => void;
  onUndo?: (id: string) => void;
}) {
  const t = useT()
  const { kept, all } = totals;
  const pending = hunks.filter((hunk) => hunk.decision === "pending").length;

  return (
    <div
      data-slot="reviewable-diff"
      className={cn(
        paper,
        "flex w-full max-w-md flex-col overflow-hidden rounded-2xl",
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <span className="min-w-0 truncate font-mono text-xs">{filename}</span>
        <span className={cn(mono, "text-muted-foreground ms-1 shrink-0 tabular-nums")}>
          {t("已接受 {kept}/{all} 个文件", { kept, all })}
        </span>
      </div>

      <div className="flex flex-col">
        {hunks.map((hunk) => (
          <div
            key={hunk.id}
            className={cn(
              "border-foreground/[0.06] border-t transition-opacity duration-300",
              hunk.decision === "discarded" && "opacity-40",
            )}
          >
            <div className="flex items-center gap-2 px-4 py-1.5">
              <span className={cn(mono, "text-muted-foreground")}>
                {hunk.range}
              </span>
              <span className="ms-auto flex items-center gap-1">
                {hunk.decision === "pending" && (onKeep || onDiscard) ? (
                  <>
                    {onDiscard && (
                      <button
                        type="button"
                        aria-label={t("放弃 {name}", {name: filename})}
                        onClick={() => onDiscard(hunk.id)}
                        className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground/90 flex h-8 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-[background-color,color,scale] duration-150 active:scale-[0.96]"
                      >
                        <XIcon className="size-3" />
                        {t("放弃")}
                      </button>
                    )}
                    {onKeep && (
                      <button
                        type="button"
                        aria-label={t("接受 {name}", {name: filename})}
                        onClick={() => onKeep(hunk.id)}
                        className="flex h-8 items-center gap-1 rounded-full bg-emerald-500/12 px-2 text-[11px] font-medium text-emerald-700 transition-[background-color,scale] duration-150 hover:bg-emerald-500/20 active:scale-[0.96] dark:text-emerald-300"
                      >
                        <CheckIcon className="size-3" />
                        {t("接受")}
                      </button>
                    )}
                  </>
                ) : (
                  <span
                    className={cn(
                      mono,
                      "fade-in animate-in duration-300",
                      hunk.decision === "kept"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-muted-foreground",
                    )}
                  >
                    {t(hunk.decision === "kept" ? "已接受" : hunk.decision === "discarded" ? "已放弃" : "待审查")}
                  </span>
                )}
              </span>
            </div>
            <div className={cn(codeScroll, "pb-1.5 font-mono text-xs")}>
              <div className={codeSurface}>
                {hunk.lines.map((line, i) => (
                  <div
                    key={`${hunk.id}-${i}`}
                    className={cn(
                      "flex px-4 py-0.5 leading-relaxed whitespace-pre",
                      line.kind === "context" && "text-muted-foreground",
                      line.kind === "added" &&
                        "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                      line.kind === "removed" &&
                        "bg-red-500/10 text-red-700 dark:text-red-300",
                    )}
                  >
                    <span className="w-4 shrink-0 select-none">
                      {GUTTER[line.kind]}
                    </span>
                    <span>{line.text}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="border-foreground/[0.06] flex items-center justify-between border-t px-4 py-2.5">
        <span className={cn(mono, "text-muted-foreground")}>
          {totals.pending > 0 ? countLabel(totals.pending, "待核对 1 个文件", "待核对 {n} 个文件") : t("全部已审查")}
        </span>
        {onUndo && pending === 0 && (
          <button
            type="button"
            disabled={pending > 0}
            aria-label={t("撤销 {name} 的决定", { name: filename })} onClick={() => onUndo(hunks[0].id)}
            className={cn(
              inkButton,
              "flex h-7 items-center rounded-full px-3 text-xs font-medium disabled:pointer-events-none disabled:opacity-30",
            )}
          >
            {t("撤销决定")}
          </button>
        )}
      </div>
    </div>
  );
}
