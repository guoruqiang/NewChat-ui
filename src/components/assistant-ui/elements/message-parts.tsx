import { activity } from "@/i18n/notices"
import { countLabel, useT } from "@/i18n"
import { MessagePrimitive, TextMessagePartProvider, useAuiState } from "@assistant-ui/react"
import { Suspense, useSyncExternalStore } from "react"
import { lazyPart } from "@/lib/lazy"
import { imagePreviews, previewNotice, subscribePreviews } from "@/lib/api/image-preview"
import { sourceLink } from "@/lib/api/search"
import { getSession } from "@/lib/api/session"
import { visibleText } from "./citations"
import { MarkdownText } from "./deferred-markdown"
import { ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./reasoning.aui"

const TaskActivity = lazyPart(() => import("./task-activity"))
const GeneratedImage = lazyPart(() => import("./generated-image"))
const legacySearch = "正在搜索："

// 历史消息里的来源在正文后面。按用途读取，避免依赖来源和思考块是否相邻。
function SearchAndReasoning() {
  const t = useT()
  const parts = useAuiState(s => s.message.parts)
  const running = useAuiState(s => s.message.status?.type === "running")
  const sources = new Map<string, string>()
  const thoughts = []
  let progress = ""
  let thinking = false
  for (const part of parts) {
    if (part.type === "source" && part.sourceType === "url") {
      const source = sourceLink(part.url, part.title, getSession()?.apiKey)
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
    } else if (running && part.type === "data" && typeof part.data === "string") {
      if (part.name === "searching") progress = part.data
      else if (part.name === "activity" && part.data.startsWith(legacySearch)) progress = part.data.slice(legacySearch.length)
    }
  }
  if (!progress && !sources.size && !thoughts.length) return null
  const label = progress ? t("正在搜索") : thinking ? t("思考中") :
    sources.size ? countLabel(sources.size, "已搜索 · 1 个来源", "已搜索 · {n} 个来源") : t("思考过程")
  const active = !!progress || thinking
  return (
    <ReasoningRoot variant="ghost" className="mb-2">
      <ReasoningTrigger active={active} label={label}
        className="gap-1 whitespace-nowrap text-[#5d5d5d] hover:text-[#0d0d0d] dark:text-[#afafaf] dark:hover:text-[#ececec]" />
      <ReasoningContent aria-busy={active} className="text-[#5d5d5d] dark:text-[#afafaf]">
        <ReasoningText className="my-1 max-h-[min(16rem,35dvh)] overscroll-contain border-l-2 py-0 ps-4">
          {progress && <p role="status">{t("正在搜索：{query}", { query: progress })}</p>}
          {thoughts}
          {sources.size > 0 && (
            <div role="group" aria-label={t("来源")} className="flex flex-wrap gap-2">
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

export function ImagePreviews() {
  const t = useT()
  const id = useAuiState(s => s.message.id)
  const frames = useSyncExternalStore(subscribePreviews, () => imagePreviews(getSession(), id))
  if (!frames?.length) return null
  return <div className="my-3 flex max-w-full flex-wrap gap-2 self-start" aria-busy="true">
    {frames.map(frame => <img key={frame.serial} src={frame.image} alt={t("生成中的预览图")}
      className="max-h-80 max-w-full rounded-2xl object-contain" />)}
  </div>
}

function Compacting() {
  const t = useT()
  const status = useAuiState(s => s.message.status)
  const stopped = status?.type === "incomplete" && status.reason === "cancelled"
  if (status?.type !== "running" && !stopped) return null
  return <p role="status" className="text-muted-foreground mt-1 text-sm">
    {t(stopped ? "已停止压缩，对话没有改变。" : "正在压缩此前的对话…")}
  </p>
}

export function AssistantParts() {
  const complete = useAuiState(s => s.message.status?.type === "complete")
  const t = useT()
  return (
    <>
      <SearchAndReasoning />
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            if (!part.text && part.status.type === "running") {
              return <span className="animate-pulse motion-reduce:animate-none" aria-label={t("正在回复")}>●</span>
            }
            const text = visibleText(part.text)
            return <div data-answer>
              {text === part.text ? <MarkdownText interactive={complete} /> :
                <TextMessagePartProvider text={text} isRunning={part.status.type === "running"}>
                  <MarkdownText interactive={complete} />
                </TextMessagePartProvider>}
            </div>
          }
          if (part.type === "data" && part.name === "task")
            return <Suspense><TaskActivity data={part.data} /></Suspense>
          if (part.type === "image") return <Suspense><GeneratedImage image={part.image} /></Suspense>
          if (part.type === "data" && part.name === "drawing" && part.status.type === "running")
            return <p role="status" className="text-muted-foreground mt-1 text-sm">{t("正在生成图像")}</p>
          if (part.type === "data" && part.name === "compacting") return <Compacting />
          if (part.type !== "data" || part.name !== "activity" || typeof part.data !== "string") return null
          if (part.data === previewNotice) return <Suspense><GeneratedImage /></Suspense>
          if (part.data.startsWith(legacySearch) || part.data === "正在生成图像" && part.status.type !== "running") return null
          return <p role="status" className="text-muted-foreground mt-1 text-sm">{activity(part.data)}</p>
        }}
      </MessagePrimitive.Parts>
      <ImagePreviews />
    </>
  )
}
