import { notice } from "@/i18n/notices"
import { localLabel, number, useT } from "@/i18n"
import { useLayoutEffect, useRef, useState, type FormEvent } from "react"
import {
  ArrowLeftIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, EyeIcon, MinusIcon,
  PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, Trash2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useModelPreference } from "@/lib/model-preference"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { compareVersions, defaultModelFilters, gptVersion, modelParameters, modelVendor, type ModelFilters } from "@/config/models"
import { useModelCatalog, type CatalogModel } from "@/lib/model-catalog"
import type { ModelInfo, Session } from "@/lib/types"
import { efforts, useImageModel, useSearchMode, useToolPreferences } from "@/lib/chat-options"
import { nativeFilesWired } from "@/runtime/convert-messages"
import { cn } from "@/lib/utils"
import { site } from "@/config/site"

const filters = ["全部", "已添加", "未添加", "多模态"] as const

const toolLabels = [
  ["web_search", "联网搜索"], ["calculate", "计算器"],
  ["count_text", "字数统计"], ["image_generation", "图像生成"],
] as const

function ToolSettings({ model }: { model?: ModelInfo }) {
  const t = useT()
  const imageModel = useImageModel()
  const canUseBuiltin = !!model && model.protocol !== "chat"
  const searchMode = useSearchMode(model?.id)
  const { disabled, setToolEnabled, temporary } = useToolPreferences()
  return (
    <fieldset className="mb-4 min-w-0 border-b pb-3">
      <legend className="font-medium">{t("工具")}</legend>
      <p className="text-muted-foreground mt-1 text-xs">{t("模型可自动调用已开启的工具。联网和生图可能额外计费。")}</p>
      <div className="mt-2 grid grid-cols-2 gap-x-6 sm:gap-x-10">
        {toolLabels.map(([id, name]) => (
          <label key={id} className="flex min-h-10 cursor-pointer items-center justify-between gap-2 text-sm">
            {localLabel(name)}<Switch checked={!disabled.includes(id)} onCheckedChange={on => setToolEnabled(id, on)} />
          </label>
        ))}
      </div>
      <label className="flex min-h-10 cursor-pointer items-center justify-between gap-2 text-sm">
        {t("使用对话接口自带的搜索")}
        <Switch disabled={!canUseBuiltin} checked={canUseBuiltin && searchMode.value === "builtin"}
          onCheckedChange={on => searchMode.setValue(on ? "builtin" : "")} />
      </label>
      <p className="text-muted-foreground text-xs">
        {t("此开关按账号和模型保存。关闭时先请求独立搜索接口（/v1/alpha/search），渠道不支持时自动打开。兼容接口（/v1/chat/completions）只能用独立搜索接口。")}
      </p>
      <label className="mt-1 flex items-center justify-between gap-3 text-sm">
        {t("图像模型")}
        <Input className="h-8 w-2/3" value={imageModel.value} placeholder={imageModel.placeholder}
          onChange={event => imageModel.setValue(event.target.value)} />
      </label>
      <p className="text-muted-foreground mt-1 text-xs">{t("生成和编辑共用此模型，留空使用站点默认值。")}</p>
      {(temporary || searchMode.temporary) && <p role="status" className="text-destructive text-xs">{t("浏览器存储受限，工具设置仅在本页生效。")}</p>}
    </fieldset>
  )
}

function ModelFilterSettings({ models, value, onChange }: {
  models: CatalogModel[]
  value: ModelFilters
  onChange: (filters: ModelFilters) => void
}) {
  const t = useT()
  const versions = new Set([defaultModelFilters.minimumGpt, value.minimumGpt])
  for (const model of models) versions.add(gptVersion(model.id))
  versions.delete("")
  return (
    <div className="mt-3 grid gap-2 text-sm sm:flex sm:items-center sm:justify-between">
      <div className="flex items-center justify-between gap-2">
        {t("GPT 最低版本")}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}
            aria-label={t("GPT 最低版本，{version}", { version: value.minimumGpt || t("不限") })}>
            {value.minimumGpt || t("不限")} <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={value.minimumGpt}
              onValueChange={minimumGpt => onChange({ ...value, minimumGpt })}>
              <DropdownMenuRadioItem value="" closeOnClick>{t("不限")}</DropdownMenuRadioItem>
              {Array.from(versions).sort(compareVersions).map(version => (
                <DropdownMenuRadioItem key={version} value={version} closeOnClick>
                  {version}{version === defaultModelFilters.minimumGpt && t("（默认）")}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <label className="flex cursor-pointer items-center justify-between gap-2" title="codex-auto-review、gpt-reserve">
        {t("隐藏审核和预留模型")}
        <Switch checked={value.hideInternal} onCheckedChange={hideInternal => onChange({ ...value, hideInternal })} />
      </label>
    </div>
  )
}

function ModelForm({ model, models, onSave, onBack }: {
  model: CatalogModel
  models: CatalogModel[]
  onSave: (models: CatalogModel[]) => void
  onBack: () => void
}) {
  const t = useT()
  const [vision, setVision] = useState(model.vision)
  const [modelId, setModelId] = useState(model.id)
  const [pdf, setPdf] = useState(model.pdf)
  const [legacy, setLegacy] = useState(model.protocol === "chat")
  const defaults = modelParameters(model)
  const [sendTemperature, setSendTemperature] = useState(defaults.sendTemperature)
  const [levels, setLevels] = useState(defaults.reasoningEfforts)
  const [options, setOptions] = useState({
    reasoning: model.reasoning !== false, web: model.web !== false,
    images: model.images !== false, tools: model.tools !== false,
  })
  const [error, setError] = useState("")
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (name: string) => String(data.get(name) ?? "").trim()
    const id = value("id")
    const contextLimit = Number(value("contextLimit"))
    if (!id) return setError("请填写模型 ID。")
    if (!Number.isSafeInteger(contextLimit) || contextLimit < 1) return setError("上下文上限必须是正整数。")
    if (models.some(item => item.id === id && item.id !== model.id)) return setError("该模型 ID 已存在。")
    const next: CatalogModel = {
      ...model, id, label: value("label") || id, vendor: modelVendor(value("vendor")), vision, edited: true,
      protocol: legacy ? "chat" : "responses", ...options,
      ...modelParameters({ sendTemperature, contextLimit, reasoningEfforts: levels }),
      pdf: pdf ?? site.pdfModels.has(id),
    }
    onSave(model.id ? models.map(item => item.id === model.id ? next : item) : [...models, next])
  }

  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      <label className="grid min-w-0 gap-1.5">
        {t("模型 ID")}
        <Input className="h-9" name="id" defaultValue={model.id} readOnly={!model.manual} required
          onChange={e => setModelId(e.target.value.trim())}
          aria-describedby={!model.manual ? "remote-model-id" : undefined}
          placeholder={t("填写接口使用的模型 ID")} autoComplete="off" />
        {!model.manual && <span id="remote-model-id" className="text-muted-foreground text-xs">{t("此 ID 由接口提供，如需其他 ID 可手动添加模型。")}</span>}
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">{t("显示名称")}
          <Input className="h-9" name="label" defaultValue={model.label} placeholder={t("默认显示模型 ID")} />
        </label>
        <label className="grid gap-1.5">{t("厂商")}
          <Input className="h-9" name="vendor" defaultValue={model.vendor} placeholder={t("其他")} />
        </label>
      </div>
      <div className="grid gap-3 rounded-xl bg-muted/50 p-3 text-sm">
        <label className="flex items-center justify-between gap-2">{t("对话接口")}
          <select value={legacy ? "chat" : "responses"} className="bg-background max-w-[68%] rounded-lg border p-1.5 text-xs"
            onChange={e => setLegacy(e.target.value === "chat")}>
            <option value="responses">/v1/responses</option>
            <option value="chat">/v1/chat/completions</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2"><EyeIcon className="size-4" />{t("多模态（支持图片）")}</span>
          <Switch checked={vision} onCheckedChange={setVision} />
        </label>
        {nativeFilesWired && <label className="flex items-center justify-between gap-3">
          {t("直接读取 PDF")}
          <Switch checked={pdf ?? site.pdfModels.has(modelId)} onCheckedChange={setPdf} />
        </label>}
        <label className="flex items-center justify-between gap-3">
          {t("上下文上限（字符）")}
          <Input className="h-8 w-28" type="number" inputMode="numeric" min={1} step={1}
            required name="contextLimit" defaultValue={defaults.contextLimit} />
        </label>
        <p className="text-muted-foreground text-xs">{t("超过此值时会在发送前提醒。实际限制由模型和服务决定。")}</p>
        <label className="flex items-center justify-between gap-3">
          {t("发送温度参数")}
          <Switch checked={sendTemperature} onCheckedChange={setSendTemperature} />
        </label>
        <fieldset className="min-w-0" disabled={!options.reasoning}>
          <legend>{t("支持的思考强度")}</legend>
          <div className="mt-1 flex flex-wrap justify-between gap-2 disabled:opacity-50">
            {efforts.slice(1).map(({ id, name }) => (
              <label key={id} className="flex min-h-8 items-center gap-1.5">
                <input type="checkbox" checked={levels.includes(id)} onChange={event =>
                  setLevels(event.target.checked ? [...levels, id] : levels.filter(level => level !== id))} />
                {localLabel(name)}
              </label>
            ))}
          </div>
        </fieldset>
        {(["reasoning", "web", "images", "tools"] as const).map(key => (
          <label key={key} className="flex items-center justify-between gap-3">
            {{ reasoning: t("推理与思考强度"), web: t("联网搜索"), images: t("图像生成"), tools: t("本机工具调用") }[key]}
            <Switch checked={options[key]}
              onCheckedChange={value => setOptions({ ...options, [key]: value })} />
          </label>
        ))}
        <p className="text-muted-foreground text-xs">
          {t("渠道支持情况以实际请求为准。联网和生图可能额外计费。")}
        </p>
      </div>
      {error && <p role="alert" className="text-destructive">{localLabel(error)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {model.id && model.manual && (
          <Button type="button" variant="destructive" onClick={() => onSave(models.filter(item => item.id !== model.id))}>
            <Trash2Icon />{t("删除模型")}
          </Button>
        )}
        <Button type="button" variant="outline" className="ml-auto" onClick={onBack}>{t("取消")}</Button>
        <Button type="submit"><CheckIcon />{t("保存模型")}</Button>
      </div>
    </form>
  )
}

export default function ModelManager({ session }: { session: Session }) {
  const t = useT()
  const { models, visibleModels, filters: rules, setFilters, error, warning, loading, save, refresh } = useModelCatalog(session)
  const enabled = visibleModels.filter(model => model.enabled)
  const { selected, remember } = useModelPreference(enabled)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<typeof filters[number]>("全部")
  const [collapsed, setCollapsed] = useState<string[]>([])
  const blank = { id: "", label: "", vendor: "", vision: true, enabled: true, manual: true }
  const [editing, setEditing] = useState<CatalogModel | null>(null)
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (editing) panel.current?.scrollIntoView({ block: "start" })
  }, [editing])
  const search = query.trim().toLowerCase()
  const groups = new Map<string, CatalogModel[]>()
  for (const item of visibleModels) {
    if (filter === "多模态" && !item.vision || filter === "已添加" && !item.enabled ||
      filter === "未添加" && item.enabled) continue
    if (![item.id, item.label, item.vendor].some(s => s.toLowerCase().includes(search))) continue
    const group = groups.get(item.vendor) ?? []
    group.push(item)
    groups.set(item.vendor, group)
  }

  function toggle(items: CatalogModel[], enabled: boolean) {
    const selected = new Set(items)
    save(models.map(model => selected.has(model) ? { ...model, enabled } : model))
  }

  return (
    <section ref={panel} aria-label={editing ? editing.id ? t("编辑模型") : t("添加模型") : t("模型列表")}
      className="grid min-w-0 gap-4 pt-4">
      <div className="min-w-0">
        {!editing && (
          <div className="mb-4 flex min-w-0 items-center justify-between gap-3 border-b pb-4">
            <h3 className="shrink-0 font-medium">{t("默认模型")}</h3>
            {selected ? (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" size="lg" className="max-w-[70%] rounded-full px-3" />}
                  aria-label={t("默认模型，{model}", { model: selected.label })}>
                  <span className="truncate">{selected.label}</span><ChevronDownIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-[min(20rem,var(--available-height))] w-64 max-w-[calc(100vw-2rem)] rounded-xl">
                  <DropdownMenuRadioGroup value={selected.id} onValueChange={remember}>
                    {enabled.map(item => (
                      <DropdownMenuRadioItem key={item.id} value={item.id} closeOnClick className="min-h-9">
                        <span className="min-w-0 truncate" title={item.id}>{item.label}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : <span className="text-muted-foreground text-xs">{t("暂无可选模型")}</span>}
          </div>
        )}
        {!editing && <ToolSettings model={selected} />}
        <div className="flex flex-wrap items-center gap-2">
          {editing && <Button variant="ghost" size="icon-sm" aria-label={t("返回模型列表")} onClick={() => setEditing(null)}><ArrowLeftIcon /></Button>}
          <h3 className="font-medium">{editing ? editing.id ? t("编辑模型") : t("添加模型") : t("模型列表")}</h3>
          {!editing && <span className="text-muted-foreground text-xs">
            {t("已添加")} {enabled.length} / {visibleModels.length}
            {models.length > visibleModels.length && t(" · 已过滤 {n} 个", { n: number(models.length - visibleModels.length) })}
          </span>}
        </div>
        {!editing && (
          <>
            <div className="mt-3 flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <SearchIcon className="text-muted-foreground absolute top-2.5 left-3 size-4" />
                <Input className="h-9 pl-9" type="search" value={query} onChange={event => { setQuery(event.target.value); setCollapsed([]) }}
                  aria-label={t("搜索模型")} placeholder={t("搜索 ID、名称或厂商")} />
              </div>
              <Button variant="outline" size="icon-lg" aria-label={t("手动添加模型")} title={t("手动添加模型")} onClick={() => setEditing(blank)}><PlusIcon /></Button>
              <Button variant="outline" size="icon-lg" aria-label={t("刷新模型列表")} title={t("刷新模型列表")} disabled={loading} onClick={refresh}>
                <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
              </Button>
            </div>
            <ModelFilterSettings models={models} value={rules} onChange={setFilters} />
            <div className="mt-3 flex flex-wrap gap-4 border-b">
              {filters.map(name => (
                <button type="button" key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}
                  className={cn("cursor-pointer border-b-2 pb-2 text-sm", filter === name ? "border-foreground font-medium" : "text-muted-foreground border-transparent")}>
                  {localLabel(name)}
                </button>
              ))}
            </div>
            {(error || warning) && <p className="text-destructive mt-3 text-sm" role="alert">{notice(error || warning || "")}</p>}
          </>
        )}
      </div>
      {editing ? (
        <ModelForm model={editing} models={models} onBack={() => setEditing(null)}
          onSave={next => { save(next); setFilter("全部"); setQuery(""); setCollapsed([]); setEditing(null) }} />
      ) : (
        <div className="min-w-0 space-y-3">
          {!groups.size && <p role="status" className="text-muted-foreground py-10 text-center">
            {loading ? t("正在获取模型列表…") : !models.length ? t("暂无模型，可手动添加") :
              !visibleModels.length ? t("所有模型已过滤，请调整上方设置") : t("没有匹配的模型")}
          </p>}
          {Array.from(groups, ([vendor, items]) => {
            const closed = collapsed.includes(vendor)
            const active = items.every(item => item.enabled)
            const actionLabel = t(active ? "移除{vendor}组内显示的模型" : "添加{vendor}组内显示的模型", { vendor: vendor === "其他" ? t("其他") : vendor })
            return (
              <section key={vendor} className="overflow-hidden rounded-xl border">
                <div className="bg-muted/75 flex items-center gap-2 pr-2">
                  <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 p-2.5 text-left font-medium"
                    type="button" aria-expanded={!closed}
                    onClick={() => setCollapsed(closed ? collapsed.filter(item => item !== vendor) : [...collapsed, vendor])}>
                    {closed ? <ChevronRightIcon className="size-4 shrink-0" /> : <ChevronDownIcon className="size-4 shrink-0" />}
                    <span className="truncate">{vendor === "其他" ? t("其他") : vendor}</span>
                    <span className="text-muted-foreground text-xs tabular-nums">{items.length}</span>
                  </button>
                  <Button variant="ghost" size="icon" title={actionLabel} aria-label={actionLabel} onClick={() => toggle(items, !active)}>
                    {active ? <MinusIcon /> : <PlusIcon />}
                  </Button>
                </div>
                {!closed && items.map(item => (
                  <div key={item.id} className={cn("flex items-center gap-1 border-t px-2 py-1.5", item.enabled && "bg-muted/20")}>
                    <div className="min-w-0 flex-1 pl-2">
                      <p className="truncate font-medium" title={item.label}>{item.label}</p>
                      {item.id !== item.label && <p title={item.id} className="text-muted-foreground truncate text-xs">{item.id}</p>}
                    </div>
                    <Button size="icon-lg" variant="ghost" title={t("编辑模型")} aria-label={t("编辑模型 {id}", { id: item.id })} onClick={() => setEditing(item)}>
                      <PencilIcon />
                    </Button>
                    <Button size="icon-lg" variant="ghost" title={item.enabled ? t("从选择器移除") : t("添加到选择器")}
                      aria-label={t(item.enabled ? "移除模型 {id}" : "添加模型 {id}", { id: item.id })} onClick={() => toggle([item], !item.enabled)}>
                      {item.enabled ? <MinusIcon /> : <PlusIcon />}
                    </Button>
                  </div>
                ))}
              </section>
            )
          })}
        </div>
      )}
    </section>
  )
}
