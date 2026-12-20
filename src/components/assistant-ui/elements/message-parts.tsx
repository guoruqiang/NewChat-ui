import { MessagePrimitive, TextMessagePartProvider, useAuiState } from "@assistant-ui/react"
import { lazy, Suspense } from "react"
import { previewNotice } from "@/lib/api/image-preview"
import { sourceLink } from "@/lib/api/search"
import { visibleText } from "./citations"
import { MarkdownText } from "./deferred-markdown"
import { ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./reasoning.aui"

const GeneratedImage = lazy(() => import("./generated-image"))
const searching = "正在搜索："

// 历史消息里的来源在正文后面。按用途读取，避免依赖来源和思考块是否相邻。
function SearchAndReasoning() {
  const parts = useAuiState(s => s.message.parts)
  const running = useAuiState(s => s.message.status?.type === "running")
  const sources = new Map<string, string>()
  const thoughts = []
  let progress = ""
  let thinking = false
  for (const part of parts) {
    if (part.type === "source" && part.sourceType === "url") {
      const source = sourceLink(part.url, part.title)
      if (source && !sources.has(source.url)) sources.set(source.url, source.title)
    } else if (part.type === "reasoning" && !part.unstable_redacted) {
      const text = visibleText(part.text)
      if (!text.trim()) continue
      const active = running && part.status.type === "running"
      thinking ||= active
      thoughts.push(
        <TextMessagePartProvider key={thoughts.length} text={text} isRunning={active}>
          <MarkdownText />
        </TextMessagePartProvider>,
      )
    } else if (running && part.type === "data" && part.name === "activity" &&
        typeof part.data === "string" && part.data.startsWith(searching)) {
      progress = part.data
    }
  }
  if (!progress && !sources.size && !thoughts.length) return null
  const label = progress ? "正在搜索" : thinking ? "思考中" :
    sources.size ? "已搜索 · " + sources.size + " 个来源" : "思考过程"
  const active = !!progress || thinking
  return (
    <ReasoningRoot variant="ghost" className="mb-2">
      <ReasoningTrigger active={active} label={label}
        className="gap-1 whitespace-nowrap text-[#5d5d5d] hover:text-[#0d0d0d] dark:text-[#afafaf] dark:hover:text-[#ececec]" />
      <ReasoningContent aria-busy={active} className="text-[#5d5d5d] dark:text-[#afafaf]">
        <ReasoningText className="my-1 max-h-[min(16rem,35dvh)] overscroll-contain border-l-2 py-0 ps-4">
          {progress && <p role="status">{progress}</p>}
          {thoughts}
          {sources.size > 0 && (
            <div role="group" aria-label="来源" className="flex flex-wrap gap-2">
              {Array.from(sources, ([url, title]) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer" title={url}
                  className="bg-muted hover:bg-accent inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1 text-xs">
                  <span className="truncate">{title}</span> ↗
                </a>
              ))}
            </div>
          )}
        </ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  )
}

export function AssistantParts() {
  return (
    <>
      <SearchAndReasoning />
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            if (!part.text && part.status.type === "running") {
              return <span className="animate-pulse motion-reduce:animate-none" aria-label="正在回复">●</span>
            }
            const text = visibleText(part.text)
            if (text === part.text) return <MarkdownText />
            return (
              <TextMessagePartProvider text={text} isRunning={part.status.type === "running"}>
                <MarkdownText />
              </TextMessagePartProvider>
            )
          }
          if (part.type === "image") return <Suspense><GeneratedImage image={part.image} /></Suspense>
          if (part.type !== "data" || part.name !== "activity" || typeof part.data !== "string") return null
          if (part.data === previewNotice) return <Suspense><GeneratedImage /></Suspense>
          if (part.data.startsWith(searching) || part.data === "正在生成图像" && part.status.type !== "running") return null
          return <p role="status" className="text-muted-foreground mt-1 text-sm">{part.data}</p>
        }}
      </MessagePrimitive.Parts>
    </>
  )
}
