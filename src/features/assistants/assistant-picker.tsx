import { lazy, Suspense } from "react"
import { findAssistant } from "@/config/assistants"
import { getAccountId } from "@/lib/api/session"
import { getChatSettings } from "./settings"

const SettingsPanel = lazy(() => import("./settings-panel"))

export type AssistantSection = "选择助手" | "自定义提示词" | "对话设置"

export function CurrentAssistant() {
  const { assistantId } = getChatSettings()
  const name = assistantId === "custom" ? "自定义" : findAssistant(assistantId)?.name ?? "默认助手"
  return <span className="text-muted-foreground ml-auto text-xs">{name}</span>
}

type AssistantPickerProps = {
  section: AssistantSection
  onClose(): void
}

export function AssistantPicker({ section, onClose }: AssistantPickerProps) {
  const accountId = getAccountId()
  if (!accountId) return null

  return (
    <Suspense fallback={<p role="status" className="py-4">正在加载设置…</p>}>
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
