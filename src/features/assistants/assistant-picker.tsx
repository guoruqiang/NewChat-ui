import { useT } from "@/i18n"
import { Suspense } from "react"
import { lazyPart } from "@/lib/lazy"
import { findAssistant } from "@/config/assistants"
import { getAccountId } from "@/lib/api/session"
import { getChatSettings } from "./settings"

const SettingsPanel = lazyPart(() => import("./settings-panel"))

export type AssistantSection = "选择助手" | "自定义提示词" | "对话设置"

export function CurrentAssistant() {
  const t = useT()
  const { assistantId } = getChatSettings()
  const name = t(assistantId === "custom" ? "自定义" : findAssistant(assistantId)?.name ?? "默认助手")
  return <span className="text-muted-foreground ml-auto text-xs">{name}</span>
}

type AssistantPickerProps = {
  section: AssistantSection
  onClose(): void
}

export function AssistantPicker({ section, onClose }: AssistantPickerProps) {
  const t = useT()
  const accountId = getAccountId()
  if (!accountId) return null

  return (
    <Suspense fallback={<p role="status" className="py-4">{t("正在加载设置…")}</p>}>
      <SettingsPanel
        key={accountId}
        accountId={accountId}
        section={section}
        initial={getChatSettings()}
        onSaved={onClose}
      />
    </Suspense>
  )
}
