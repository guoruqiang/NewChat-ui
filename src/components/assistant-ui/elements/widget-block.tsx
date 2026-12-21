import { useEffect, useRef, useState, type ReactNode } from "react"
import { RotateCwIcon } from "lucide-react"
import { useT } from "@/i18n"
import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import { ghostButton, paper } from "./surfaces"

export default function WidgetBlock({ code, children }: { code: string; children: ReactNode }) {
  const t = useT()
  const frame = useRef<HTMLIFrameElement>(null)
  const [source, showSource] = useState(false)
  const [run, restart] = useState(0)
  useEffect(() => {
    function resize({ source, data }: MessageEvent) {
      const target = frame.current
      if (target && source === target.contentWindow && Number.isFinite(data)) {
        target.height = String(Math.max(144, Math.min(data, window.innerHeight * 0.8)))
      }
    }
    window.addEventListener("message", resize)
    return () => window.removeEventListener("message", resize)
  }, [])
  return <div data-slot="web-preview" className={paper + " flex w-full flex-col overflow-hidden rounded-b-2xl"}>
    <div className="flex items-center gap-1.5 px-2.5 py-2 text-xs">
      <button type="button" className={ghostButton + " h-7 gap-1.5 px-2"} onClick={() => {
        showSource(false)
        restart(run + 1)
      }}>
        <RotateCwIcon className="size-3.5" />{t("重新运行")}
      </button>
      <button type="button" className={ghostButton + " h-7 px-2"} onClick={() => showSource(!source)}>
        {t(source ? "预览" : "查看源码")}
      </button>
    </div>
    {source && children}
    <iframe ref={frame} key={run} sandbox="allow-scripts" title={t("交互小工具")} src="/widget.html"
      referrerPolicy="no-referrer" hidden={source} className="border-foreground/[0.07] w-full border-t bg-white"
      onLoad={event => {
        // 无同源权限的中继页具有不透明来源，只传这一段已脱敏的代码。
        event.currentTarget.contentWindow!.postMessage(redactCredentials(code, getSession()?.apiKey), "*")
      }} />
  </div>
}
