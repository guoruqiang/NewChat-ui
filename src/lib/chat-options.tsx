import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react"
import { useAui, useAuiState } from "@assistant-ui/react"
import { site } from "@/config/site"
import { modelParameters } from "@/config/models"
import type { Memory } from "./memories"
import { memoryChanges, prefixFor } from "./storage"
import { getSession } from "./api/session"
import { modelCatalog } from "./model-catalog"
import { validImageOptions } from "./image-options"
import type { ChatRequest, ImageOptions, ChatTool, ModelInfo, TaskMode } from "./types"

export const efforts = [
  { id: "low", name: "轻度" }, { id: "medium", name: "中" },
  { id: "high", name: "高" }, { id: "xhigh", name: "极高" }, { id: "ultra", name: "Ultra" },
]

export function modelEfforts(model?: ModelInfo) {
  if (model?.reasoning === false) return []
  const supported = modelParameters(model).reasoningEfforts
  return efforts.filter(item => supported.includes(item.id))
}

export function savedEffort(key: string) {
  const value = preference(key)
  return efforts.find(item => item.id === value)?.id ?? "low"
}

export function modelEffort(model: ModelInfo | undefined, value: string) {
  const levels = modelEfforts(model)
  return levels.find(item => item.id === value) ?? levels.find(item => item.id === "low")
}

type ToolId = NonNullable<ChatRequest["enabledTools"]>[number]
const tools: ToolId[] = ["web_search", "calculate", "count_text", "image_generation"]

export function abilities(model?: ModelInfo) {
  const protocol = model?.protocol === "chat" ? "chat" : "responses"
  return {
    protocol, reasoning: model?.reasoning !== false,
    web_search: model?.web !== false,
    image_generation: model?.images !== false,
    local: model?.tools !== false,
  } as const
}

export const Options = createContext({ temporary: false, effort: "low", setEffort: (_value: string) => {} })
export const useEffort = () => useContext(Options)
const noop = () => () => {}

// 只存被关闭的工具，默认全部启用。浏览器限制存储时，本页内仍可停用。
const memory = new Map<string, string>()
const changes = new Set<() => void>()
export function subscribe(listener: () => void) {
  changes.add(listener)
  window.addEventListener("storage", listener)
  return () => {
    changes.delete(listener)
    window.removeEventListener("storage", listener)
  }
}

function storageKey(name = "tools") {
  const session = getSession()
  const account = session?.keyId ?? session?.accountId
  return account && "new-api-chat:" + account + ":" + name
}

export function preference(key?: string) {
  if (!key) return ""
  try { return memory.get(key) ?? localStorage.getItem(key) ?? "" }
  catch { return memory.get(key) ?? "" }
}

export function savePreference(key: string | undefined, value: string, persistent = false) {
  if (!key) return
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    memory.delete(key)
  } catch (error) {
    if (persistent) throw error
    memory.set(key, value)
  }
  changes.forEach(listener => listener())
}

const disabledTools = () => preference(storageKey("tools"))
const imageOverride = () => preference(storageKey("image-model"))
export const getImageModel = () => imageOverride().trim() || site.imageModel

// 在发起提问时固定存储键。渠道返回较晚时不能写进另一账号或刚切换的模型。
export function searchMode(model?: string) {
  const key = model && storageKey("search-mode:" + model)
  return {
    read: () => preference(key),
    setValue: (mode: "" | "builtin") => savePreference(key, mode),
    temporary: !!key && memory.has(key),
  }
}

function setToolEnabled(id: ToolId, enabled: boolean) {
  const disabled = disabledTools().split(",")
  savePreference(storageKey("tools"), tools.filter(tool => tool === id ? !enabled : disabled.includes(tool)).join(","))
}

export function useSearchMode(model?: string) {
  const { read, setValue, temporary } = searchMode(model)
  return { value: useSyncExternalStore(subscribe, read), setValue, temporary }
}

function rawImageOptions(value: string) {
  try {
    const saved = JSON.parse(value)
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved as ImageOptions
  } catch { /* 损坏的选项按自动处理 */ }
  return {}
}

export function getImageOptions() {
  return validImageOptions(rawImageOptions(preference(storageKey("image-options"))), getImageModel())
}

export function useImageOptions() {
  const key = storageKey("image-options")
  const raw = useSyncExternalStore(subscribe, () => preference(key))
  const model = useSyncExternalStore(subscribe, getImageModel)
  const selected = validImageOptions(rawImageOptions(raw), model)
  function change(field: keyof ImageOptions, value?: number | string) {
    // 只更新当前字段，换模型时保留临时不可用的选项。
    savePreference(key, JSON.stringify({ ...rawImageOptions(preference(key)), [field]: value }))
  }
  return { selected, model, change, clear: () => savePreference(key, "") }
}

export function useImageModel() {
  const value = useSyncExternalStore(subscribe, imageOverride)
  return { value, placeholder: site.imageModel, setValue: (next: string) => savePreference(storageKey("image-model"), next) }
}

export function useToolPreferences() {
  const disabled = useSyncExternalStore(subscribe, disabledTools).split(",")
  const temporary = ["tools", "image-model"].some(name => memory.has(storageKey(name) ?? ""))
  return { disabled, setToolEnabled, temporary }
}

export function toolOptions(model?: ModelInfo, disabled = disabledTools().split(",")) {
  const capabilities = abilities(model)
  const enabledTools = tools.filter(id =>
    !disabled.includes(id) && capabilities[id === "calculate" || id === "count_text" ? "local" : id])
  return {
    ...capabilities, enabledTools,
    web_search: enabledTools.includes("web_search"),
    local: enabledTools.includes("calculate") || enabledTools.includes("count_text"),
    image_generation: enabledTools.includes("image_generation"),
  }
}

/** 编程、工作、深度研究和生图任务都要靠工具调用。返回不能使用的原因。 */
export function taskIssue(model?: ModelInfo) {
  return model?.tools === false ? "当前模型已关闭工具调用。" as const : undefined
}

export function requiredTools(custom?: Record<string, unknown>): ChatTool[] {
  const values = Array.isArray(custom?.requiredTools) ? custom.requiredTools : [custom?.tool]
  return values.filter((item): item is ChatTool => item === "web_search" || item === "image_generation" || item === "local")
}

export function useCurrentModel() {
  const id = useAuiState(s => s.modelContext.modelName)
  const session = getSession()
  const catalog = session && modelCatalog(session)
  return useSyncExternalStore(catalog?.subscribe ?? noop,
    () => catalog?.snapshot().models.find(m => m.id === id))
}

export function useImageMode() {
  const aui = useAui()
  const [work] = useFeature("work")
  const model = useCurrentModel()
  const { disabled } = useToolPreferences()
  const available = work && !taskIssue(model) && toolOptions(model, disabled).image_generation
  const active = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.image === true)
  function choose(on: boolean, target?: string) {
    const composer = aui.thread.composer()
    const item = aui.threads.item("main")
    const { image: _image, ...other } = item.getState().custom ?? {}
    if (on && other.mode === "code") delete other.mode
    item.updateCustom(on ? { ...other, image: true } : other)
    const { tool: _tool, requiredTools: _required, imageTarget: _target, ...draft } = composer.getState().runConfig.custom ?? {}
    const required = requiredTools(composer.getState().runConfig.custom).filter(t => t !== "image_generation")
    if (on) {
      if (target) draft.imageTarget = target
      delete draft.code
      delete draft.preset
    }
    composer.setRunConfig({ custom: required.length ? { ...draft, requiredTools: required } : draft })
    document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
  }
  return { active: available && active, available, choose }
}

export function useTools() {
  const image = useImageMode()
  const aui = useAui()
  const id = useAuiState(s => s.modelContext.modelName)
  const custom = useAuiState(s => s.composer.runConfig.custom)
  const model = useCurrentModel()
  const { disabled } = useToolPreferences()
  const enabled = toolOptions(model, disabled)
  const selected = requiredTools(custom)
  const required = selected.filter(key => enabled[key])

  const update = useCallback((next: ChatTool[]) => {
    const { tool: _tool, requiredTools: _required, ...other } = aui.composer.getState().runConfig.custom ?? {}
    aui.composer.setRunConfig({ custom: next.length ? { ...other, requiredTools: next } : other })
  }, [aui])
  useEffect(() => {
    if (id && required.length !== selected.length) update(required)
  }, [id, required, selected, update])

  function choose(key: ChatTool, on = true) {
    if (key === "image_generation" && image.available) return image.choose(on)
    const next = required.filter(item => item !== key)
    if (on && enabled[key]) next.push(key)
    update(next)
    document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
  }
  function reset() {
    const custom = aui.composer.getState().runConfig.custom
    if (custom && (custom.code || custom.preset || custom.imageTarget || custom.imageOptions || requiredTools(custom).length)) {
      const { code: _code, preset: _preset, imageTarget: _target, imageOptions: _options, imageModel: _model, tool: _tool, requiredTools: _required, ...other } = custom
      aui.composer.setRunConfig({ custom: other })
    }
  }
  return { required, choose, enabled, reset, image } as const
}


// 站点控制是否可用，用户只保存与默认值不同的选择。
export function useSendWhileRunning() {
  const key = storageKey("send-while-running")
  const value = useSyncExternalStore(subscribe, () => preference(key))
  return [value === "queue" ? "queue" : "supplement",
    (next: string) => savePreference(key, next === "queue" ? next : "")] as const
}

const defaults = { pages: true, schedule: true, runCode: true, widgets: true, imagePreview: true, autoOpen: true, summary: false, statusAsk: false, memory: false, suggestions: false, notify: true, code: true, work: true, agents: true, office: true, unified: true }
type Feature = keyof typeof defaults
export const siteFeature = (name: Feature) => site.features[name]
export function featureEnabled(name: Feature) {
  const saved = preference(storageKey("feature:" + name))
  return siteFeature(name) && (defaults[name] ? saved !== "off" : saved === "on")
}
export function useFeature(name: Feature) {
  const enabled = useSyncExternalStore(subscribe, () => featureEnabled(name))
  return [enabled, (next: boolean) => savePreference(storageKey("feature:" + name), next === defaults[name] ? "" : next ? "on" : "off", name === "schedule")] as const
}

// 开启记忆后默认自动提取。选择仅手动管理时只使用已有记忆，不再为此请求模型。
const manualMemory = () => preference(storageKey("memory-mode")) === "manual"
export const autoMemory = () => featureEnabled("memory") && !manualMemory()
export function useMemoryMode() {
  const [enabled, enable] = useFeature("memory")
  const manual = useSyncExternalStore(subscribe, manualMemory)
  return [!enabled ? "off" : manual ? "manual" : "on", (next: string) => {
    savePreference(storageKey("memory-mode"), next === "manual" ? "manual" : "")
    enable(next !== "off")
  }] as const
}

export function useMemories(account?: string) {
  const [list, setList] = useState<Memory[]>([])
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!account) return
    const load = () => import("./memories").then(m => m.readMemories(account)).then(setList, () => fail(true))
    void load()
    memoryChanges.addEventListener(account, load)
    const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(prefixFor(account) + "memories")
    if (channel) channel.onmessage = load
    return () => {
      memoryChanges.removeEventListener(account, load)
      channel?.close()
    }
  }, [account])
  return { list: account ? list : [], failed }
}

export function taskMode(value: unknown) {
  return (value === "work" || value === "code") && featureEnabled(value) ? value : undefined
}

export function runMode(threadMode: unknown, effort: string, model?: ModelInfo): TaskMode | undefined {
  const mode = taskMode(threadMode)
  if (mode === "code" || !featureEnabled("unified")) return mode
  // v0.2 的显式工作会话可继续使用，标签关闭后才交还档位决定。
  if (taskIssue(model) || model?.reasoning === false) return
  if (mode === "work" && (effort || modelEfforts(model).length) ||
      ["medium", "high", "xhigh", "ultra"].includes(effort)) return taskMode("work")
}

export function useTaskMode() {
  const aui = useAui()
  const [unified] = useFeature("unified")
  const { effort, setEffort } = useEffort()
  const model = useCurrentModel()
  const level = modelEffort(model, effort)
  const [work] = useFeature("work")
  const [agents] = useFeature("agents")
  const { disabled } = useToolPreferences()
  const [code] = useFeature("code")
  const value = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.mode)
  const running = useAuiState(s => s.thread.isRunning)
  function choose(mode?: "work" | "code") {
    if (aui.thread.getState().isRunning) return
    if (once) toggleCode()
    const item = aui.threads.item("main")
    const { mode: _previous, ...other } = item.getState().custom ?? {}
    if (mode === "code") delete other.image
    item.updateCustom(mode ? { ...other, mode } : other)
    document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
  }
  const once = useAuiState(s => s.composer.runConfig.custom?.code === true)
  const selected = runMode(once && code ? "code" : value, level?.id ?? "", model)
  // 由思考强度自动进入的工作模式，模型菜单已显示档位，也可在那里切回轻度。
  const automatic = unified && selected === "work" && runMode(undefined, level?.id ?? "", model) === "work"
  const preset = useAuiState(s => s.composer.runConfig.custom?.preset)
  const issue = taskIssue(model)
  const canResearch = work && !!model && !issue && toolOptions(model, disabled).web_search && selected !== "code"
  const research = canResearch && preset === "research"
  function exitImage() {
    const item = aui.threads.item("main")
    if (item.getState().custom?.image) {
      const { image: _image, ...other } = item.getState().custom!
      item.updateCustom(other)
    }
  }
  function toggleResearch() {
    if (!research) exitImage()
    const { preset: _preset, imageTarget: _target, ...other } = aui.composer.getState().runConfig.custom ?? {}
    aui.composer.setRunConfig({ custom: research ? other : { ...other, preset: "research" } })
    document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus()
  }
  useEffect(() => {
    if (model && !canResearch && preset === "research") {
      const { preset: _preset, ...other } = aui.composer.getState().runConfig.custom!
      aui.composer.setRunConfig({ custom: other })
    }
  }, [aui, model, canResearch, preset])
  function toggleCode() {
    if (!once) exitImage()
    const { code: _code, preset: _preset, imageTarget: _target, ...other } = aui.composer.getState().runConfig.custom ?? {}
    aui.composer.setRunConfig({ custom: once ? other : { ...other, code: true } })
  }
  function clear() {
    if (running) return
    if (once) return toggleCode()
    if (unified && selected === "work") setEffort("low")
    if (value) choose()
  }
  return { canResearch, research, toggleResearch, searchLabel: agents ? "分工检索" as const : "分章检索" as const,
    work, code, unified, selected, automatic, level, running, issue, choose, clear, toggleCode, canToggleCode: code && !issue && value !== "code" }
}
