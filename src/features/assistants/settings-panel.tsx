import { localLabel, useT } from "@/i18n"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { DialogClose } from "@/components/ui/dialog"
import { ChevronDownIcon } from "lucide-react"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { assistants, findAssistant } from "@/config/assistants"
import { useModelPreference } from "@/lib/model-preference"
import { getSession } from "@/lib/api/session"
import { modelEffort, modelEfforts, useEffort } from "@/lib/chat-options"
import { useModelCatalog } from "@/lib/model-catalog"
import type { ChatSettings, Session } from "@/lib/types"
import type { AssistantSection } from "./assistant-picker"
import { saveChatSettings } from "./settings"

const options = [
  { id: "", name: "默认助手" },
  ...assistants,
  { id: "custom", name: "自定义" },
]

interface PanelProps {
  accountId: string
  section: AssistantSection
  initial: ChatSettings
  onSaved(): void
}

export default function SettingsPanel(props: PanelProps) {
  const session = getSession()
  return session && session.accountId === props.accountId ? <AccountSettings {...props} session={session} /> : null
}

function AccountSettings({ session, accountId, section, initial, onSaved }: PanelProps & { session: Session }) {
  const t = useT()
  const id = useId()
  const promptOnly = section === "自定义提示词"
  const fullSettings = section === "对话设置"
  const [selectedId, setSelectedId] = useState(promptOnly ? "custom" : initial.assistantId ?? "")
  const [custom, setCustom] = useState(selectedId === "custom" ? initial.systemPrompt ?? "" : "")
  const { effort, setEffort } = useEffort()
  // 临时聊天的设置弹窗仍在持久会话中。两边按相同的模型偏好过滤，思考强度各自保存。
  const { visibleModels } = useModelCatalog(session)
  const { selected } = useModelPreference(visibleModels.filter(model => model.enabled))
  const efforts = modelEfforts(selected)
  const [level, setLevel] = useState(effort)
  const activeLevel = modelEffort(selected, level)
  const levelLabel = activeLevel ? localLabel(activeLevel.name) : t("选择强度")
  const [temperature, setTemperature] = useState(initial.temperature)
  const [count, setCount] = useState(initial.contextCount?.toString() ?? "")
  const [error, setError] = useState("")
  const systemPrompt = selectedId === "custom" ? custom : findAssistant(selectedId)?.systemPrompt ?? ""
  const contextCount = count === "" ? undefined : Number(count)
  const invalidCount = contextCount !== undefined && (!Number.isSafeInteger(contextCount) || contextCount < 1)
  const emptyPrompt = selectedId === "custom" && !systemPrompt.trim()

  function reset() {
    setSelectedId("")
    setCustom("")
    if (fullSettings) {
      setLevel("low")
      setTemperature(undefined)
      setCount("")
    }
    setError("")
  }

  function save() {
    const next = { assistantId: selectedId, systemPrompt, temperature, contextCount }
    if (!saveChatSettings(accountId, next)) {
      setError("设置保存失败，请检查本机存储权限和可用空间。")
      return
    }
    if (level !== effort) setEffort(level)
    onSaved()
  }

  return (
    <div data-slot="settings-panel" className="flex min-w-0 flex-col gap-4 pt-4">
      {!fullSettings && (
        <>
          <h3 className="font-medium">{t("内置助手与自定义提示词")}</h3>
          <div role="group" aria-label={t("选择助手")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1 [:lang(en)_&]:max-sm:grid-cols-2">
            {options.map((option) => (
              <Button
                key={option.id}
                type="button"
                variant="ghost"
                aria-pressed={option.id === selectedId}
                onClick={() => setSelectedId(option.id)}
                className="min-h-9 h-auto min-w-0 px-1 text-xs whitespace-normal text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:text-sm"
              >
                {localLabel(option.name)}
              </Button>
            ))}
          </div>
        </>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor={id + "-prompt"}>{t("系统提示词")}</Label>
        <Textarea
          id={id + "-prompt"}
          autoFocus={promptOnly && window.innerWidth >= 768}
          value={systemPrompt}
          onChange={(event) => {
            setCustom(event.target.value)
            setSelectedId("custom")
          }}
          placeholder={t("例如，请先给出结论，再解释原因。")}
          className={fullSettings ? "max-h-40 min-h-24 leading-relaxed" : "max-h-72 min-h-40 leading-relaxed"}
        />
        {emptyPrompt && <p className="text-xs text-muted-foreground">{t("请输入提示词，或恢复默认。")}</p>}
      </div>

      {fullSettings && (
        <>
          <div className="flex flex-col gap-2 border-t pt-4">
            <div className="flex items-center gap-2">
              <Label id={id + "-temperature"} htmlFor={id + "-switch"}>{t("自定义温度")}</Label>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {temperature?.toFixed(1) ?? t("模型默认")}
              </span>
              <Switch
                id={id + "-switch"}
                checked={temperature !== undefined}
                onCheckedChange={(checked) => setTemperature(checked ? 1 : undefined)}
              />
            </div>
            {temperature !== undefined && (
              <>
                <Slider
                  aria-labelledby={id + "-temperature"}
                  thumbAlignment="center"
                  min={0}
                  max={2}
                  step={0.1}
                  value={[temperature]}
                  onValueChange={(value) => setTemperature(typeof value === "number" ? value : value[0])}
                  className="px-1.5 py-2"
                />
                <p className="text-xs text-muted-foreground">{t("温度越低，回答越稳定。温度越高，表达越多样。")}</p>
              </>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={id + "-context"}>{t("上下文条数")}</Label>
              <Input
                id={id + "-context"}
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                placeholder={t("全部")}
                aria-invalid={invalidCount}
                aria-describedby={id + "-context-help"}
                className="w-24"
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
            </div>
            <p id={id + "-context-help"} className="text-xs text-muted-foreground">
              {invalidCount ? t("请填写大于或等于 1 的整数。") : t("只发送最近几条消息，包含当前提问。留空发送全部。")}
            </p>
          </div>
          {!!efforts.length && <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{t("思考强度")}</span>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" className="min-w-24 justify-between" />}
                aria-label={t("默认思考强度，{level}", { level: levelLabel })}>
                {levelLabel}<ChevronDownIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="rounded-xl">
                <DropdownMenuRadioGroup value={activeLevel?.id ?? ""} onValueChange={setLevel}>
                  {efforts.map(item => (
                    <DropdownMenuRadioItem key={item.id} value={item.id} closeOnClick className="min-h-9">
                      {localLabel(item.name)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>}
        </>
      )}

      <p className="text-muted-foreground text-xs leading-5">
        {fullSettings ? t("保存后从下一条消息起生效。思考强度仅用于支持推理的模型。") :
          t("保存后，此账号的所有对话从下一条消息起使用所选助手和提示词。")}
      </p>
      {!fullSettings && invalidCount && (
        <p role="alert" className="text-destructive text-sm">{t("请在「对话」中修正上下文条数后再保存。")}</p>
      )}
      {error && <p role="alert" className="text-destructive text-sm">{localLabel(error)}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="button" variant="ghost" className="mr-auto" onClick={reset}>{t("恢复默认")}</Button>
        <DialogClose render={<Button type="button" variant="outline" />}>{t("取消")}</DialogClose>
        <Button type="button" disabled={invalidCount || emptyPrompt} onClick={save}>{t("保存")}</Button>
      </div>
    </div>
  )
}
