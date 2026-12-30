import { MessagePartPrimitive } from "@assistant-ui/react"
import { lazy, Suspense, type FC } from "react"
import { loadPart } from "@/lib/lazy"

// 加载时按正文排版，空行分段，段内的软换行交给浏览器折叠。
function Paragraphs({ children, ...props }: { children: string }) {
  return (
    <div {...props}>
      {children.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map((text, index) => (
        <p key={index} className="my-3 leading-relaxed first:mt-0 last:mb-0">{text}</p>
      ))}
    </div>
  )
}

function PlainText() {
  return <MessagePartPrimitive.Text smooth={false} className="whitespace-pre-wrap" />
}

export const loadMarkdown = () => import("./markdown-text")

// 回复与思考过程共享渲染器。首次加载或离线时也能读到原文。
const Renderer = lazy<FC<{ interactive?: boolean }>>(() => loadPart(loadMarkdown).then(
  ({ MarkdownText }) => ({ default: MarkdownText }),
  () => ({ default: PlainText }),
))

export function MarkdownText({ interactive }: { interactive?: boolean }) {
  return (
    <Suspense fallback={<MessagePartPrimitive.Text smooth={false} component={Paragraphs} />}>
      <Renderer interactive={interactive} />
    </Suspense>
  )
}
