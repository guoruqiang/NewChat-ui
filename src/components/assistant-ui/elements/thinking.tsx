import { countLabel, useT } from "@/i18n"
import { TextMessagePartProvider, type PartState } from "@assistant-ui/react"
import { useState, type ReactNode } from "react"
import { sourceLink } from "@/lib/api/search"
import { getSession } from "@/lib/api/session"
import { cn } from "@/lib/utils"
import { visibleText } from "./citations"
import { MarkdownText } from "./deferred-markdown"
import { ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./reasoning.aui"

const tone = "text-[#5d5d5d] dark:text-[#afafaf]"

/** 普通回答和工作任务共用的思考显示。平时只有一行，没有内容时不能展开。full 用于步骤较多的任务，不限制高度。 */
export function Thinking({ active, label, seconds, full, children }: {
  active: boolean; label: string; seconds?: number; full?: boolean; children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  if (!children) return <p className={cn(tone, "py-1.5 text-sm")}>
    <span className={cn("leading-none", active && "shimmer motion-reduce:animate-none")}>{label}</span>
  </p>
  return <ReasoningRoot variant="ghost" className="mb-0" streaming={active} open={open} onOpenChange={setOpen}>
    <ReasoningTrigger active={active} label={label} duration={seconds}
      className={cn(tone, "max-w-full gap-1 text-start hover:text-[#0d0d0d] dark:hover:text-[#ececec]")} />
    {/* 渐隐只留边缘，不盖住第一行和最新一行，也不叠到输入框上面。 */}
    <ReasoningContent aria-busy={active} className={cn(tone, "isolate [&>.aui-reasoning-fade]:h-2")}>
      <ReasoningText className={cn("my-1 border-l-2 py-0 ps-4", full ? "max-h-none" : "max-h-[min(16rem,35dvh)] overscroll-contain")}>
        {children}
      </ReasoningText>
    </ReasoningContent>
  </ReasoningRoot>
}

export function Thought({ text, active }: { text: string; active: boolean }) {
  return <TextMessagePartProvider text={visibleText(text)} isRunning={active}><MarkdownText /></TextMessagePartProvider>
}

/** 思考用时，不满一秒时不显示。 */
export function thoughtSeconds(started?: number, ended?: number) {
  return started && ended && Math.round((ended - started) / 1000) || undefined
}

export function sourcesOf(parts: readonly PartState[]) {
  const sources = new Map<string, string>()
  for (const part of parts) {
    if (part.type !== "source" || part.sourceType !== "url") continue
    const source = sourceLink(part.url, part.title, getSession()?.apiKey)
    if (source && !sources.has(source.url)) sources.set(source.url, source.title)
  }
  return sources
}

export function useThoughtLabel() {
  const t = useT()
  return (sources: number) => sources ? countLabel(sources, "已搜索 · 1 个来源", "已搜索 · {n} 个来源") : t("思考过程")
}

export function Sources({ sources }: { sources: ReadonlyMap<string, string> }) {
  const t = useT()
  if (!sources.size) return null
  return <div role="group" aria-label={t("来源")} className="flex flex-wrap gap-2">
    {Array.from(sources, ([url, title]) => (
      <a key={url} href={url} target="_blank" rel="noopener noreferrer" title={url}
        className="bg-muted hover:bg-accent inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1 text-xs">
        <span className="truncate">{title}</span> ↗
      </a>
    ))}
  </div>
}
