import { notice } from "@/i18n/notices"
import { localLabel, useT } from "@/i18n"
import { ChevronDownIcon } from "lucide-react"
import { ModelSelector, type ModelOption } from "@/components/assistant-ui/elements/model-selector.aui"
import { useModelSelectorContext } from "@/components/assistant-ui/elements/model-selector"
import { Button } from "@/components/ui/button"
import { useLogin } from "@/components/layout/login-context"
import { useModelPreference } from "@/lib/model-preference"
import { modelEffort, modelEfforts, useEffort } from "@/lib/chat-options"
import { useModelCatalog } from "@/lib/model-catalog"
import { getSession } from "@/lib/api/session"
import type { ModelInfo, Session } from "@/lib/types"

const trigger = "text-muted-foreground hover:bg-black/[0.07] hover:text-foreground h-9 min-w-0 max-w-56 gap-1 rounded-full px-2.5 text-[15px] max-md:px-2 dark:hover:bg-white/15"

// 去掉 GPT- 前缀，和 ChatGPT 输入框里的「6.3 Astra」写法一致；支持的思考强度紧跟在后面。
function PickerValue() {
  const t = useT()
  const { selectedModel, efforts, effort } = useModelSelectorContext()
  if (!selectedModel) return <span>{t("选择模型")}</span>
  const level = efforts?.find(item => item.id === effort)?.name
  const name = String(selectedModel.name).replace(/^gpt-(?=\d)/i, "")
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="truncate">{name}</span>
      {level && <span className="shrink-0 text-blue-600 dark:text-blue-400">{level}</span>}
    </span>
  )
}

function AvailableModels({ models, header }: { models: ModelInfo[]; header?: boolean }) {
  const t = useT()
  const { effort, setEffort } = useEffort()
  const { selected, remember } = useModelPreference(models)

  const groups = new Map<string, ModelOption[]>()
  for (const model of models) {
    const { id, label, vendor } = model
    const efforts = modelEfforts(model).map(item => ({ ...item, name: localLabel(item.name) }))
    const option = { id, name: label, keywords: [vendor], efforts: efforts.length > 0 ? efforts : undefined }
    const group = groups.get(vendor)
    if (group) group.push(option)
    else groups.set(vendor, [option])
  }

  return (
    <ModelSelector
      models={Array.from(groups.values()).flat()}
      value={selected.id}
      onValueChange={remember}
      effort={modelEffort(selected, effort)?.id ?? ""}
      onEffortChange={setEffort}
      variant="ghost"
      className={trigger}
      contentClassName="flex max-h-(--available-height) max-w-[calc(100vw-2rem)] flex-col [&_[data-slot=command-list]]:min-h-0 [&_[data-slot=command]]:min-h-0"
      side={header ? "bottom" : "top"}
      align={header ? "center" : "end"}
      trigger={<PickerValue />}
      searchable
    >
      <ModelSelector.Search />
      <ModelSelector.List>
        <ModelSelector.Empty />
        {Array.from(groups, ([vendor, items]) => (
          <ModelSelector.Group key={vendor} heading={vendor === "其他" ? t("其他") : vendor}>
            {items.map((model) => (
              <ModelSelector.Item
                key={model.id}
                model={model}
                aria-label={model.id === model.name ? model.name : model.name + " " + model.id}
              />
            ))}
          </ModelSelector.Group>
        ))}
      </ModelSelector.List>
      <ModelSelector.Effort className="flex-wrap gap-1 px-2" />
    </ModelSelector>
  )
}

function AccountModels({ session, header }: { session: Session; header?: boolean }) {
  const t = useT()
  const { models, visibleModels, unsupported, setFilters, error, refresh, loading } = useModelCatalog(session)
  const enabled = visibleModels.filter(model => model.enabled)
  if (enabled.length) return <AvailableModels models={enabled} header={header} />
  if (models.some(model => model.enabled)) {
    return (
      <Button variant="ghost" size="sm" className="rounded-full px-2"
        onClick={() => setFilters({ minimumGpt: "", hideInternal: false })}>
        {t("显示已过滤的模型")}
      </Button>
    )
  }
  if (models.length) return <span role="status" className="text-muted-foreground text-xs">{t("请在设置中添加模型")}</span>
  if (unsupported && !loading) return <span role="status" className="text-muted-foreground text-xs">{t("暂无支持的模型，本站目前支持 GPT、Gemini 和 DeepSeek 系列")}</span>
  if (!error || loading) return <span role="status" className="text-muted-foreground text-xs">{t("正在加载模型…")}</span>
  return (
    <span role="status" className="text-destructive flex min-w-0 items-center gap-1 text-xs">
      <span className="line-clamp-2 max-w-40 sm:max-w-56">{notice(error)}</span>
      <Button type="button" variant="link" size="xs" onClick={refresh}>{t("重试")}</Button>
    </span>
  )
}

// 访客点击直接打开登录弹窗，登录后再选择模型。
function GuestModels() {
  const t = useT()
  const login = useLogin()
  return (
    <Button variant="ghost" className={trigger} aria-haspopup="dialog" title={t("登录后选择模型")} onClick={login}>
      {t("选择模型")} <ChevronDownIcon className="size-3.5 opacity-50" />
    </Button>
  )
}

// 桌面放在输入框右侧，手机放在顶部中间，菜单随之向上或向下展开。模型和思考强度在同一个菜单里选择。
export function ModelPicker({ signedIn = true, header }: { signedIn?: boolean; header?: boolean }) {
  const session = getSession()
  return (
    <div data-model-picker className="flex min-w-0 items-center">
      {!signedIn ? <GuestModels /> : session ? <AccountModels key={session.keyId ?? session.accountId} session={session} header={header} /> : null}
    </div>
  )
}
