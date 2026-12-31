"use client"

import { useFeature } from "@/lib/chat-options"
import { unavailable } from "@/features/runner/fallback"
import { useT } from "@/i18n"
import "@assistant-ui/react-markdown/styles/dot.css"

import {
  type CodeHeaderProps,
  type SyntaxHighlighterProps,
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
  memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown"
import remarkGfm from "remark-gfm"
import { createContext, lazy, Suspense, useEffect, type FC, memo, useCallback, useContext, useMemo, useState } from "react"
import { useAuiState, type TextMessagePartProps } from "@assistant-ui/react"
import { CheckIcon, CopyIcon, ImageIcon } from "lucide-react"

import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { cn } from "@/lib/utils"
import { getSession } from "@/lib/api/session"
import { credentialUrl } from "@/runtime/tasks/redact"
import { canPreload, hostOf } from "../utils/href"

type MarkdownTextProps = Partial<TextMessagePartProps> & {
  interactive?: boolean
  components?: Parameters<typeof memoizeMarkdownComponents>[0]
  componentsByLanguage?: MarkdownTextPrimitiveProps["componentsByLanguage"]
  /**
   * Origins whose images load as the message renders. An image from any
   * other origin waits for a click, since its URL comes from the model and
   * loading it tells that host the chat was viewed. Same-page paths always
   * load; `["*"]` loads every `http:` and `https:` origin.
   */
  imageOrigins?: readonly string[] | undefined
}

const Interactive = createContext(false)
const ImageOriginsContext = createContext<readonly string[] | undefined>(undefined)

const isShallowEqual = (a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined) =>
  a !== undefined &&
  b !== undefined &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(b).every((key) => a[key] === b[key])

const useShallowStable = <T extends Record<string, unknown> | undefined>(value: T): T => {
  const [stable, setStable] = useState(value)
  if (value !== stable && !isShallowEqual(stable, value)) {
    setStable(value)
    return value
  }
  return stable
}

function PlainCode({ components: { Pre, Code }, code }: SyntaxHighlighterProps) {
  return (
    <Pre>
      <Code>{code}</Code>
    </Pre>
  )
}

const Shiki = lazy<FC<SyntaxHighlighterProps>>(() =>
  import("./shiki-highlighter.aui").then(
    ({ SyntaxHighlighter }) => ({ default: SyntaxHighlighter }),
    () => ({ default: PlainCode }),
  ),
)
const Mermaid = lazy<FC<SyntaxHighlighterProps>>(() =>
  import("./mermaid-diagram.aui").then(
    ({ MermaidDiagram }) => ({ default: MermaidDiagram }),
    () => ({ default: PlainCode }),
  ),
)

const originalCode = () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> })
const ChartBlock = lazy(() => import("./chart-block").catch(originalCode))
const CodeRunner = lazy(() => import("./code-runner").catch(unavailable))
const WidgetBlock = lazy(() => import("./widget-block").catch(originalCode))

function CodeBlock(props: SyntaxHighlighterProps) {
  const interactive = useContext(Interactive)
  const [enabled] = useFeature("widgets")
  const [runCode] = useFeature("runCode")
  const fallback = <PlainCode {...props} />
  const name = props.language.toLowerCase()
  if (name === "chart" || name === "html-widget") {
    if (!enabled || name === "html-widget" && !interactive) return fallback
    const Block = name === "chart" ? ChartBlock : WidgetBlock
    return <Suspense fallback={fallback}><Block code={props.code}>{fallback}</Block></Suspense>
  }
  if (!name || name === "text" || name === "plaintext") return fallback
  return <>
    <Suspense fallback={fallback}>
      {name === "mermaid" ? <Mermaid {...props} /> : <Shiki {...props} language={name} />}
    </Suspense>
    {runCode && interactive && (name === "python" || name === "javascript" || name === "js") &&
      <Suspense><CodeRunner key={name + props.code} language={name} code={props.code} /></Suspense>}
  </>
}

function useMathPlugins() {
  const hasMath = useAuiState((s) => {
    const part = s.optional.part
    if (part?.type !== "text" && part?.type !== "reasoning") return false
    return /\$|\\[[(]|(?:`{3,}|~{3,})\s*math\b|\[\/(?:inline|math)\]/.test(part.text)
  })
  const [plugins, setPlugins] = useState<typeof import("./markdown-text.math").mathPlugins>()
  useEffect(() => {
    if (!hasMath || plugins) return
    let active = true
    import("./markdown-text.math").then(
      (module) => {
        if (active) setPlugins(module.mathPlugins)
      },
      () => {
        /* 离线时保留原公式文本 */
      },
    )
    return () => {
      active = false
    }
  }, [hasMath, plugins])
  return hasMath ? plugins : undefined
}

// 模型有时不加代码块，直接给出整段 SVG 或网页代码。原始 HTML 不渲染，按代码显示，避免留下空白。
function fenceMarkup(text: string) {
  const start = /^<(svg|html|!doctype html)\b/im.exec(text)
  if (!start || (text.slice(0, start.index).match(/^ {0,3}(?:`{3,}|~{3,})/gm)?.length ?? 0) % 2) return text
  const svg = start[1].toLowerCase() === "svg"
  const close = svg ? "</svg>" : "</html>"
  const found = text.toLowerCase().indexOf(close, start.index)
  const end = found < 0 ? text.length : found + close.length
  return text.slice(0, start.index) + "\n~~~~" + (svg ? "svg" : "html") + "\n" + text.slice(start.index, end) + "\n~~~~\n" + text.slice(end)
}

const MarkdownTextImpl: FC<MarkdownTextProps> = ({ components, componentsByLanguage, imageOrigins, interactive: complete = false }) => {
  const math = useMathPlugins()
  const preprocess = useCallback((text: string) => math ? math.preprocess(fenceMarkup(text)) : fenceMarkup(text), [math])
  const interactive = useAuiState(s => {
    const part = s.optional.part
    return complete && part?.type === "text" && /html-widget|(?:`{3,}|~{3,})\s*(?:python|javascript|js)\b/i.test(part.text)
  })
  // 错误提示出现时同步展示已收到的正文。defer 在同一渲染器挂载期间不能改变。
  const incomplete = useAuiState(s => s.optional.part?.status.type === "incomplete")
  const stableComponents = useShallowStable(components)
  const stableComponentsByLanguage = useShallowStable(componentsByLanguage)
  const markdownComponents = useMemo(() => {
    if (!stableComponents) return defaultComponents
    return {
      ...defaultComponents,
      ...memoizeMarkdownComponents(stableComponents),
    }
  }, [stableComponents])

  return (
    <Interactive value={interactive}><ImageOriginsContext.Provider value={imageOrigins}>
      <MarkdownTextPrimitive
        remarkPlugins={math ? [remarkGfm, ...math.remarkPlugins] : [remarkGfm]}
        rehypePlugins={math?.rehypePlugins}
        preprocess={preprocess}
        skipHtml
        className="aui-md min-w-0"
        components={markdownComponents}
        componentsByLanguage={stableComponentsByLanguage}
        key={incomplete || interactive ? "plain" : "normal"}
        smooth={!incomplete && !interactive}
        defer={!incomplete && !interactive}
      />
    </ImageOriginsContext.Provider></Interactive>
  )
}

export const MarkdownText = memo(MarkdownTextImpl)

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const t = useT()
  const { isCopied, copyToClipboard } = useCopyToClipboard()
  const onCopy = () => {
    if (!code || isCopied) return
    copyToClipboard(code)
  }

  return (
    <div className="aui-code-header-root border-border/50 bg-muted/50 mt-3 flex items-center justify-between rounded-t-xl border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground min-w-0 truncate font-medium lowercase">
        {language || t("代码")}
      </span>
      <TooltipIconButton tooltip={isCopied ? t("已复制") : t("复制代码")} onClick={onCopy}>
        {!isCopied && (
          <CopyIcon className="animate-in zoom-in-75 fade-in duration-150 motion-reduce:animate-none" />
        )}
        {isCopied && (
          <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out motion-reduce:animate-none" />
        )}
      </TooltipIconButton>
    </div>
  )
}

const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn("aui-md-h1 mt-5 mb-2 scroll-m-20 text-xl font-semibold first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn("aui-md-h2 mt-5 mb-2 scroll-m-20 text-lg font-semibold first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-base font-semibold first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-base font-medium first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn("aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn("aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p className={cn("aui-md-p my-3 leading-relaxed first:mt-0 last:mb-0", className)} {...props} />
  ),
  a: ({ className, ...props }) => props.href && credentialUrl(props.href, getSession()?.apiKey) ? <span>{props.children}</span> : (
    <a
      className={cn("aui-md-a text-primary hover:text-primary/80 underline underline-offset-2", className)}
      {...props}
      target="_blank"
      rel="noopener noreferrer"
    />
  ),
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "aui-md-blockquote border-muted-foreground/30 text-muted-foreground my-3 border-s-2 ps-4",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn("aui-md-ul marker:text-muted-foreground my-3 ms-5 list-disc [&>li]:mt-1", className)}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn("aui-md-ol marker:text-muted-foreground my-3 ms-5 list-decimal [&>li]:mt-1", className)}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr className={cn("aui-md-hr border-muted-foreground/20 my-3", className)} {...props} />
  ),
  table: ({ className, ...props }) => (
    <div className="aui-md-table-wrapper my-3 overflow-x-auto">
      <table className={cn("aui-md-table w-full border-separate border-spacing-0", className)} {...props} />
    </div>
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "aui-md-th bg-muted min-w-20 px-3 py-1.5 text-start font-medium first:rounded-ss-lg last:rounded-se-lg [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "aui-md-td min-w-20 border-muted-foreground/20 border-s border-b px-3 py-1.5 text-start last:border-e [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => <li className={cn("aui-md-li leading-relaxed", className)} {...props} />,
  strong: ({ className, ...props }) => (
    <strong className={cn("aui-md-strong font-semibold", className)} {...props} />
  ),
  sup: ({ className, ...props }) => (
    <sup className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)} {...props} />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "aui-md-pre border-border/50 bg-muted/30 overflow-x-auto rounded-t-none rounded-b-xl border border-t-0 p-3.5 text-[13px] leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  img: function Image({ className, src, alt, ...props }) {
  const t = useT()
    const origins = useContext(ImageOriginsContext)
    const [approved, setApproved] = useState<string>()
    const url = typeof src === "string" && !credentialUrl(src, getSession()?.apiKey) ? src : undefined
    if ((url === undefined || approved !== url) && !canPreload(url, origins)) {
      const host = hostOf(url)
      if (!host) return alt ? <span className="aui-md-img-alt">{alt}</span> : null
      return (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault()
            setApproved(url)
          }}
          className="aui-md-img-placeholder border-border/60 text-muted-foreground hover:bg-muted/50 inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 align-middle text-xs"
        >
          <ImageIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-[38%] shrink-0 truncate">{alt || t("图片")}</span>
          <span className="min-w-0 text-start wrap-anywhere opacity-80">{t("· 从 {host} 加载", { host })}</span>
        </button>
      )
    }
    return (
      // A picture wrapper marks a deliberate native img for the Next.js lint, because
      // next/image needs per-host config for runtime URLs and only exists in Next.js.
      <picture className="contents">
        <img
          src={url}
          alt={alt ?? ""}
          referrerPolicy="no-referrer"
          className={cn("aui-md-img max-w-full rounded-lg", className)}
          {...props}
        />
      </picture>
    )
  },
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock()
    return (
      <code
        className={cn(
          !isCodeBlock && "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-[0.85em]",
          className,
        )}
        {...props}
      />
    )
  },
  CodeHeader,
  SyntaxHighlighter: CodeBlock,
})
