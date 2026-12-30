import { useSyncExternalStore } from "react"
import { useAuiState } from "@assistant-ui/react"
import { useT } from "@/i18n"
import { notice } from "@/i18n/notices"
import { askedFor, subscribeAsked } from "@/lib/follow-ups"
import { ThreadFollowupSuggestions } from "./follow-up-suggestions.aui"

export default function FollowUps() {
  const t = useT()
  const metadata = useAuiState(s => s.message.metadata)
  const asked = useSyncExternalStore(subscribeAsked, () => askedFor(metadata))
  const saved = useAuiState(s => s.thread.suggestions)
  if (asked === "pending") return <p role="status" className="text-muted-foreground mt-2 text-sm">{t("正在生成追问建议…")}</p>
  const list = asked ?? saved
  const error = list[0]?.custom?.error
  if (asked && !asked.length) return <p role="status" className="text-muted-foreground mt-2 text-sm">{t("没有可推荐的追问。")}</p>
  return typeof error === "string" ?
    <p role="alert" className="text-destructive mt-2 text-sm wrap-anywhere">{t("无法生成追问建议。")} {notice(error)}</p> :
    <ThreadFollowupSuggestions suggestions={list} />
}
