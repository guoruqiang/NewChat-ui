import { MessagePartPrimitive } from "@assistant-ui/react"
import { lazy, Suspense, type FC } from "react"

function PlainText() {
  return <MessagePartPrimitive.Text smooth={false} className="whitespace-pre-wrap" />
}

// 回复与思考过程共享渲染器。首次加载或离线时也能读到原文。
const Renderer = lazy<FC>(() => import("./markdown-text").then(
  ({ MarkdownText }) => ({ default: MarkdownText }),
  () => ({ default: PlainText }),
))

export function MarkdownText() {
  return (
    <Suspense fallback={<PlainText />}>
      <Renderer />
    </Suspense>
  )
}
