import { ChevronDownIcon } from "lucide-react"
import { ModelSelector, type ModelOption } from "@/components/assistant-ui/elements/model-selector.aui"
import { useModelSelectorContext } from "@/components/assistant-ui/elements/model-selector"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useApiKeyDialog, useLogin } from "@/components/layout/login-context"
import { site } from "@/config/site"
import { useModelPreference } from "@/lib/model-preference"
import { modelEfforts, useEffort } from "@/lib/chat-options"
import { useModelCatalog } from "@/lib/model-catalog"
import { getSession } from "@/lib/api/session"
import type { ModelInfo, Session } from "@/lib/types"

const trigger = "text-muted-foreground hover:bg-black/[0.07] hover:text-foreground h-9 min-w-0 max-w-36 gap-1 sm:max-w-56 rounded-full px-2.5 text-[15px] dark:hover:bg-white/15"

// 去掉 GPT- 前缀，和 ChatGPT 输入框里的「6.3 Astra」写法一致；思考强度非自动时紧跟在后面。
function PickerValue() {
  const { selectedModel, efforts, effort } = useModelSelectorContext()
  if (!selectedModel) return <span>选择模型</span>
  const level = effort && effort !== "auto" ? efforts?.find(item => item.id === effort)?.name : undefined
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="truncate">{String(selectedModel.name).replace(/^gpt-(?=\d)/i, "")}</span>
      {level && <span className="shrink-0 text-blue-600 dark:text-blue-400">{level}</span>}
    </span>
  )
}

function AvailableModels({ models }: { models: ModelInfo[] }) {
  const { effort, setEffort } = useEffort()
  const { selected, remember } = useModelPreference(models)

  const groups = new Map<string, ModelOption[]>()
  for (const model of models) {
    const { id, label, vendor } = model
    const efforts = modelEfforts(model)
    const option = { id, name: label, keywords: [vendor], efforts: efforts.length > 1 ? efforts : undefined }
    const group = groups.get(vendor)
    if (group) group.push(option)
    else groups.set(vendor, [option])
  }

  return (
    <ModelSelector
      models={Array.from(groups.values()).flat()}
      value={selected.id}
      onValueChange={remember}
      effort={modelEfforts(selected).some(item => item.id === effort) ? effort : "auto"}
      onEffortChange={setEffort}
      variant="ghost"
      className={trigger}
      contentClassName="flex max-h-(--available-height) max-w-[calc(100vw-2rem)] flex-col [&_[data-slot=command-list]]:min-h-0 [&_[data-slot=command]]:min-h-0"
      side="top"
      align="end"
      trigger={<PickerValue />}
      searchable
    >
      <ModelSelector.Search />
      <ModelSelector.List>
        <ModelSelector.Empty />
        {Array.from(groups, ([vendor, items]) => (
          <ModelSelector.Group key={vendor} heading={vendor}>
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
      <ModelSelector.Effort className="gap-1 px-2" />
    </ModelSelector>
  )
}

function AccountModels({ session }: { session: Session }) {
  const { models, visibleModels, setFilters, error, refresh, loading } = useModelCatalog(session)
  const enabled = visibleModels.filter(model => model.enabled)
  if (enabled.length) return <AvailableModels models={enabled} />
  if (models.some(model => model.enabled)) {
    return (
      <Button variant="ghost" size="sm" className="rounded-full px-2"
        onClick={() => setFilters({ minimumGpt: "", hideInternal: false })}>
        显示已过滤的模型
      </Button>
    )
  }
  if (models.length) return <span role="status" className="text-muted-foreground text-xs">请在设置中添加模型</span>
  if (!error || loading) return <span role="status" className="text-muted-foreground text-xs">正在加载模型…</span>
  return (
    <span role="status" className="text-destructive flex min-w-0 items-center gap-1 text-xs">
      <span className="line-clamp-2 max-w-40 sm:max-w-56">{error}</span>
      <Button type="button" variant="link" size="xs" onClick={refresh}>重试</Button>
    </span>
  )
}

function GuestModels() {
  const login = useLogin()
  const openKey = useApiKeyDialog()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className={trigger} />}>
        选择模型 <ChevronDownIcon className="size-3.5 opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-44 rounded-xl p-1.5">
        {site.hasLoginRedirect && <DropdownMenuItem onClick={login}>登录后选择模型</DropdownMenuItem>}
        <DropdownMenuItem onClick={openKey}>手动输入 API 密钥</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// 放在输入框右侧，模型和思考强度在同一个菜单里选择。
export function ModelPicker({ signedIn = true }: { signedIn?: boolean }) {
  const session = getSession()
  return (
    <div data-model-picker className="flex min-w-0 items-center">
      {!signedIn ? <GuestModels /> : session ? <AccountModels key={session.accountId} session={session} /> : null}
    </div>
  )
}
