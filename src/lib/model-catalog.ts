import { useEffect, useSyncExternalStore } from "react"
import {
  defaultModelFilters, getModelInfo, matchesModelFilters, modelParameters, vendorOf, type ModelFilters,
} from "@/config/models"
import { apiClient } from "./api/client"
import { serverDetail } from "./api/errors"
import { takeVerifiedModels } from "./api/http"
import { getSession } from "./api/session"
import { ApiError, type ModelInfo, type Session } from "./types"

export type CatalogModel = ModelInfo & { enabled: boolean; manual?: boolean; edited?: boolean }
export const groupHint = "请检查 API 密钥是否有效、分组是否正确。"

function validModel(item: CatalogModel) {
  return item && typeof item.id === "string" && !!item.id.trim() &&
    typeof item.label === "string" && typeof item.vendor === "string" &&
    typeof item.vision === "boolean" && typeof item.enabled === "boolean"
}

function load(key: string): CatalogModel[] {
  try {
    const models = JSON.parse(localStorage.getItem(key) ?? "null")
    if (Array.isArray(models) && models.every(validModel) && new Set(models.map(item => item.id)).size === models.length) {
      // 旧缓存可能使用小写厂商名、渠道名、旧的图片默认值或上下文上限。保留用户逐项编辑过的厂商和能力。
      return (models as CatalogModel[]).map(model => ({
        ...model,
        ...modelParameters(model),
        vendor: model.edited || model.manual ? model.vendor : getModelInfo(model.id).vendor,
        vision: model.edited || model.manual ? model.vision : getModelInfo(model.id).vision,
        ...!model.edited && !model.manual && { contextLimit: getModelInfo(model.id).contextLimit },
      }))
    }
  } catch { /* 缓存损坏或浏览器不允许读取时重新获取 */ }
  return []
}

function loadFilters(key: string): ModelFilters {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null")
    if (typeof saved?.hideInternal === "boolean" && typeof saved.minimumGpt === "string" &&
      (!saved.minimumGpt || /^\d+\.\d+$/.test(saved.minimumGpt))) {
      // 旧版默认是 5.6，统一升级到新的默认版本。
      const minimumGpt = saved.minimumGpt === "5.6" ? defaultModelFilters.minimumGpt : saved.minimumGpt
      return { minimumGpt, hideInternal: saved.hideInternal }
    }
  } catch { /* 无法读取时使用默认规则 */ }
  return defaultModelFilters
}

function merge(models: ModelInfo[], previous: CatalogModel[]) {
  const old = new Map(previous.map(item => [item.id, item]))
  const result = new Map<string, CatalogModel>()
  for (const model of models) {
    const item = old.get(model.id)
    result.set(model.id, item?.edited || item?.manual ? item : { ...model, enabled: item?.enabled ?? true })
  }
  for (const item of previous) {
    if (item.manual) result.set(item.id, item)
  }
  return [...result.values()]
}

function createCatalog(session: Session) {
  const key = `new-api-chat:${session.keyId ?? session.accountId}:models`
  const filterKey = key + ":filters"
  const listeners = new Set<() => void>()
  let state = { models: load(key), filters: loadFilters(filterKey), loading: false, error: "", warning: "" }
  let started = false

  function update(patch: Partial<typeof state>) {
    state = { ...state, ...patch }
    listeners.forEach(listener => listener())
  }

  function persist(storageKey: string, value: CatalogModel[] | ModelFilters) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value))
      return ""
    } catch {
      return "浏览器存储空间不足或受限，模型设置仅在本页生效。"
    }
  }

  function save(models: CatalogModel[]) {
    update({ models, warning: persist(key, models) })
  }

  function setFilters(filters: ModelFilters) {
    update({ filters, warning: persist(filterKey, filters) })
  }

  async function refresh() {
    if (state.loading || getSession() !== session) return
    update({ loading: true, error: "" })
    try {
      const models = await apiClient.listModels()
      if (getSession() !== session) return
      if (models.length) save(merge(models, state.models))
      else update({ error: "暂无可用的对话模型。" + groupHint })
    } catch (error) {
      const detail = error instanceof ApiError ? serverDetail(error) : ""
      update({ error: "获取模型列表失败。" + detail + (detail ? " " : "") + groupHint })
    } finally {
      update({ loading: false })
    }
  }

  function start() {
    if (started || getSession() !== session) return
    started = true
    // 输入 API 密钥时已经获取过列表，优先使用这次结果。
    const verified = takeVerifiedModels(session)
    if (verified?.length) save(merge(verified, state.models))
    else if (verified) update({ error: "暂无可用的对话模型。" + groupHint })
    else if (!state.models.length) void refresh()
  }

  return {
    snapshot: () => state, save, setFilters, refresh, start,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const catalogs = new WeakMap<Session, ReturnType<typeof createCatalog>>()

export function modelCatalog(session: Session) {
  let catalog = catalogs.get(session)
  if (!catalog) {
    catalog = createCatalog(session)
    catalogs.set(session, catalog)
  }
  return catalog
}

// 只列出本站支持的系列和用户手动添加的模型。其余模型留在缓存中但不显示，也不受过滤开关影响。
export function shownModel(model: CatalogModel) {
  return !!model.manual || !!vendorOf(model.id)
}

export function useModelCatalog(session: Session) {
  const catalog = modelCatalog(session)
  const state = useSyncExternalStore(catalog.subscribe, catalog.snapshot)
  useEffect(() => catalog.start(), [catalog])
  // 从完整目录派生列表，调整过滤时不改动逐项设置，也不需要重新请求接口。
  const models = state.models.filter(shownModel)
  const visibleModels = models.filter(model => matchesModelFilters(model.id, state.filters))
  // 设置页只编辑可见部分，保存时把隐藏的模型原样放回。手动添加了同名 ID 时以手动项为准，避免缓存出现重复项。
  const save = (next: CatalogModel[]) => {
    const ids = new Set(next.map(model => model.id))
    catalog.save([...next, ...state.models.filter(model => !shownModel(model) && !ids.has(model.id))])
  }
  const unsupported = state.models.length - models.length
  return { ...state, models, visibleModels, unsupported, setFilters: catalog.setFilters, save, refresh: catalog.refresh }
}
