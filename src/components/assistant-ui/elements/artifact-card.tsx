"use client";

import { useT } from "@/i18n"
import type { ComponentProps } from "react";
import { ArrowUpRightIcon, DownloadIcon, FileTextIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono, paper } from "./surfaces";

export function ArtifactCard({
  title,
  meta,
  onOpen,
  onDownload,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "title" | "meta" | "onOpen" | "onDownload"
> & {
  title: string;
  meta: string;
  onOpen(): void;
  onDownload(): void;
}) {
  const t = useT()
  return (
    <div
      data-slot="artifact-card"
      className={cn(
        paper,
        "group relative flex w-full max-w-xs items-center gap-3 rounded-[20px] p-3.5 transition-transform duration-150 hover:-translate-y-px active:scale-[0.98]",
        className,
      )}

      {...props}
    >
      <span className="bg-foreground/[0.05] text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-xl">
        <FileTextIcon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onOpen} aria-label={t("打开 {name}", { name: title })} className="block w-full truncate text-start text-[13.5px] font-medium after:absolute after:inset-0">{title}</button>
        <p className={cn(mono, "fade-in blur-in-[2px] animate-in text-muted-foreground truncate duration-300 motion-reduce:animate-none")}>
          {meta}
        </p>
      </div>
      <ArrowUpRightIcon className="text-foreground/35 size-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
      <button type="button" aria-label={t("下载 {name}", { name: title })} onClick={onDownload} className="hover:bg-muted relative flex size-8 shrink-0 items-center justify-center rounded-full"><DownloadIcon className="size-4" /></button>
    </div>
  );
}
