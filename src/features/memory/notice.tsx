import { useRef, useSyncExternalStore } from "react"
import { useAuiState } from "@assistant-ui/react"
import { useSettings } from "@/components/layout/settings-context"
import { useT } from "@/i18n"
import { noticeChanges, notices } from "./store"

export default function MemoryNotice() {
  const t = useT()
  const settings = useSettings()
  const ref = useRef<HTMLButtonElement>(null)
  const message = useAuiState(s => s.message)
  const notice = useSyncExternalStore(listener => {
    noticeChanges.addEventListener(message.id, listener)
    return () => noticeChanges.removeEventListener(message.id, listener)
  }, () => notices.get(message.metadata))
  if (notice === undefined) return null
  if (notice !== "ok") return <p role="alert" className="text-destructive text-sm">{t("无法更新记忆。")} {notice}</p>
  return <button ref={ref} className="fade-in zoom-in-95 animate-in flex items-center gap-1 self-start rounded-full bg-blue-500/12 px-2.5 py-1 text-xs text-blue-700 duration-300 motion-reduce:animate-none dark:text-blue-300"
    onClick={() => settings?.open({ category: "personalization", memory: true, finalFocus: ref })}>{t("已更新记忆")}</button>
}
