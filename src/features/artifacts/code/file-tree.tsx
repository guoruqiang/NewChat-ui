import { useT } from "@/i18n"
import type { FileDecision } from "../types"
import type { ComponentProps } from "react";
import { ChevronDownIcon, FileIcon, FolderIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono, paper } from "@/components/assistant-ui/elements/surfaces";
import { countLabel } from "@/i18n"

export interface FileTreeNode {
  path: string;
  name: string;
  depth: number;
  kind: "folder" | "file";
  decision?: FileDecision;
  additions?: number;
  deletions?: number;
}

export function FileTree({
  nodes,
  selected,
  onChoose,
  totalAdditions,
  totalDeletions,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "nodes" | "selected" | "onChoose" | "totalAdditions" | "totalDeletions"
> & {
  nodes: readonly FileTreeNode[];
  selected: string;
  onChoose(path: string): void;
  totalAdditions: number;
  totalDeletions: number;
}) {
  const t = useT()
  const files = nodes.filter((node) => node.kind === "file").length;

  return (
    <div
      data-slot="file-tree" role="group" aria-label={t("文件树")}
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col gap-2 rounded-2xl p-3.5",
        className,
      )}

      {...props}
    >
      <div className="flex items-baseline justify-between px-1">
        <span className="text-[13.5px] font-medium">{countLabel(files, "1 个文件", "{n} 个文件")}</span>
        <span className={cn(mono, "tabular-nums")}>
          <span className="text-emerald-600 dark:text-emerald-400">
            +{totalAdditions}
          </span>{" "}
          <span className="text-red-600 dark:text-red-400">
            −{totalDeletions}
          </span>
        </span>
      </div>

      <div className="flex flex-col">
        {nodes.map((node) => (
          <button type="button" disabled={node.kind === "folder"} aria-pressed={selected === node.path}
            onClick={() => onChoose(node.path)} title={node.path} key={node.path}
            className="text-start aria-pressed:bg-muted min-h-9 fade-in slide-in-from-left-1 animate-in fill-mode-both hover:bg-foreground/[0.03] flex items-center gap-2 rounded-lg px-1 py-1 text-[13px] transition-colors duration-300 motion-reduce:animate-none"
            style={{ paddingInlineStart: `${0.25 + node.depth * 0.85}rem` }}
          >
            {node.kind === "folder" ? (
              <>
                <ChevronDownIcon className="text-muted-foreground size-3 shrink-0" />
                <FolderIcon className="text-muted-foreground size-3.5 shrink-0" />
                <span className="text-foreground/60 min-w-0 flex-1 truncate">
                  {node.name}
                </span>
              </>
            ) : (
              <>
                <FileIcon className="text-muted-foreground ms-3 size-3.5 shrink-0" />
                <span className="text-foreground/85 min-w-0 flex-1 truncate">
                  {node.name}
                </span>
                <span className="text-muted-foreground shrink-0 text-[11px]">{t(node.decision === "kept" ? "已接受" : node.decision === "discarded" ? "已放弃" : node.decision ? "待审查" : "未修改")}</span>
                <span className={cn(mono, "shrink-0 tabular-nums")}>
                  {node.additions ? (
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{node.additions}
                    </span>
                  ) : null}{" "}
                  {node.deletions ? (
                    <span className="text-red-600 dark:text-red-400">
                      −{node.deletions}
                    </span>
                  ) : null}
                </span>
              </>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
