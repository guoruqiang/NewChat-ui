import { useAuiState } from "@assistant-ui/react"
import { useT } from "@/i18n"
import { notice } from "@/i18n/notices"
import { ThreadFollowupSuggestions } from "./follow-up-suggestions.aui"

export default function FollowUps() {
  const t = useT()
  const error = useAuiState(s => s.thread.suggestions[0]?.custom?.error)
  return typeof error === "string" ?
    <p role="alert" className="text-destructive mt-2 text-sm wrap-anywhere">{t("无法生成追问建议。")} {notice(error)}</p> :
    <ThreadFollowupSuggestions />
}
