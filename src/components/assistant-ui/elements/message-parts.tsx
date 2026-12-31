import { activity } from "@/i18n/notices"
import { useT } from "@/i18n"
import { MessagePrimitive, TextMessagePartProvider, useAuiState } from "@assistant-ui/react"
import { Suspense, useSyncExternalStore } from "react"
import { lazyPart } from "@/lib/lazy"
import { imagePreviews, previewNotice, subscribePreviews } from "@/lib/api/image-preview"
import { useReplyCollecting } from "@/lib/image-progress"
import { getSession } from "@/lib/api/session"
import { visibleText } from "./citations"
import { MarkdownText } from "./deferred-markdown"
import { Sources, sourcesOf, Thinking, Thought, thoughtSeconds, useThoughtLabel } from "./thinking"

const TaskActivity = lazyPart(() => import("./task-activity"))
const GeneratedImage = lazyPart(() => import("./generated-image"))
const legacySearch = "正在搜索："

// 历史消息里的来源在正文后面。按用途读取，避免依赖来源和思考块是否相邻。
function SearchAndReasoning({ waiting }: { waiting: boolean }) {
  const t = useT()
  const named = useThoughtLabel()
  const parts = useAuiState(s => s.message.parts)
  const running = useAuiState(s => s.message.status?.type === "running")
  const sources = sourcesOf(parts)
  const thoughts = []
  let progress = ""
  let thinking = waiting
  let seconds: number | undefined
  for (const part of parts) {
    if (part.type === "reasoning" && !part.unstable_redacted) {
      if (!visibleText(part.text).trim()) continue
      const active = running && part.status.type === "running"
      thinking ||= active
      seconds = thoughtSeconds(part.timing?.startedAt, part.timing?.completedAt)
      thoughts.push(<Thought key={thoughts.length} text={part.text} active={active} />)
    } else if (running && part.type === "data" && typeof part.data === "string") {
      if (part.name === "searching") progress = part.data
      else if (part.name === "activity" && part.data.startsWith(legacySearch)) progress = part.data.slice(legacySearch.length)
    }
  }
  const active = !!progress || thinking
  if (!active && !sources.size && !thoughts.length) return null
  return <div className="mb-2">
    <Thinking active={active} seconds={active ? undefined : seconds}
      label={progress ? t("正在搜索") : thinking ? t("思考中") : named(sources.size)}>
      {(!!progress || !!thoughts.length || !!sources.size) && <>
        {progress && <p role="status">{t("正在搜索：{query}", { query: progress })}</p>}
        {thoughts}
        <Sources sources={sources} />
      </>}
    </Thinking>
  </div>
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
  // 工作任务的思考、搜索和步骤在同一处显示。
  const task = useAuiState(s => s.message.parts.some(p => p.type === "data" && p.name === "task"))
  const answered = useAuiState(s => s.message.parts.some(p => p.type === "text" && !!p.text.trim()))
  const collecting = useReplyCollecting(useAuiState(s => s.message.id))
  return (
    <>
      {!task && <SearchAndReasoning waiting={collecting && !answered} />}
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            if (!part.text && part.status.type === "running") {
              return !collecting && <span className="animate-pulse motion-reduce:animate-none" aria-label={t("正在回复")}>●</span>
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
