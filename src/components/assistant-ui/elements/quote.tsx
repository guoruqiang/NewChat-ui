import { ComposerPrimitive, MessagePrimitive, SelectionToolbarPrimitive, useAuiState, type TextMessagePartComponent } from "@assistant-ui/react"
import { useEffect, type ComponentProps } from "react"
import { XIcon } from "lucide-react"
import { useT } from "@/i18n"
import { loadMarkdown } from "./deferred-markdown"
import { fileSegments } from "@/runtime/context"

function AnswerSelection(props: ComponentProps<"div">) {
  const t = useT()
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const node = selection.getRangeAt(0).commonAncestorContainer
  if (!(node instanceof Element ? node : node.parentElement)?.closest("[data-answer]")) return null
  const style = { ...props.style,
    left: "clamp(5rem, " + props.style!.left + ", 100vw - 5rem)",
    top: "clamp(3rem, " + props.style!.top + ", 100dvh - 8px)",
  }
  return <div {...props} style={style} className="bg-popover flex items-center gap-1 rounded-lg border px-1 py-1">
    <SelectionToolbarPrimitive.Quote
      onClick={() => document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus({ preventScroll: true })}
      className="text-popover-foreground hover:bg-accent flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors">
      {t("引用并追问")}
    </SelectionToolbarPrimitive.Quote>
  </div>
}

export function SelectionToolbar() {
  // 提问后就加载渲染器。等回答出现再加载，会在加载完时替换整段文字，用户刚选中的内容随之丢失。
  useEffect(() => { void loadMarkdown().catch(() => {}) }, [])
  return <SelectionToolbarPrimitive.Root asChild><AnswerSelection /></SelectionToolbarPrimitive.Root>
}

export function ComposerQuote() {
  const t = useT()
  return <ComposerPrimitive.Quote className="bg-muted/60 mx-3 mt-2 flex items-start gap-2 rounded-lg px-3 py-2">
    <ComposerPrimitive.QuoteText className="text-muted-foreground line-clamp-2 min-w-0 flex-1 text-sm wrap-anywhere" />
    <ComposerPrimitive.QuoteDismiss asChild>
      <button type="button" aria-label={t("取消引用")}
        className="text-muted-foreground/70 hover:bg-accent hover:text-foreground shrink-0 rounded-sm p-0.5 transition-colors">
        <XIcon className="size-3.5" />
      </button>
    </ComposerPrimitive.QuoteDismiss>
  </ComposerPrimitive.Quote>
}

export function MessageQuote() {
  return <MessagePrimitive.Quote>
    {({ text }) => <p className="mb-2 line-clamp-2 min-w-0 border-s-2 ps-2 text-sm italic opacity-80">{text}</p>}
  </MessagePrimitive.Quote>
}

export const DirectiveText: TextMessagePartComponent = ({ text }) => (
  <span className="whitespace-pre-wrap">
    {useAuiState(s => s.message.metadata.custom.runOutput === true) ? text : fileSegments(text).map((part, index) => {
      if (typeof part === "string") return part
      return <span key={index} data-slot="directive-text-chip"
        className="aui-directive-chip rounded-md bg-current/10 px-1.5 py-0.5 text-[13px] leading-none">@{part.label}</span>
    })}
  </span>
)
