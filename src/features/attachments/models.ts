import { useSyncExternalStore } from "react"
import { getModelInfo } from "@/config/models"
import { site } from "@/config/site"
import { getSession } from "@/lib/api/session"
import { modelCatalog } from "@/lib/model-catalog"

export function supportsImages(name?: string) {
  if (!name) return false
  const session = getSession()
  const model = session && modelCatalog(session).snapshot().models.find(item => item.id === name)
  return model?.vision ?? getModelInfo(name).vision
}

const noSubscription = () => () => {}
export function useImageSupport(name?: string) {
  const session = getSession()
  return useSyncExternalStore(session ? modelCatalog(session).subscribe : noSubscription, () => supportsImages(name))
}

export function supportsPdf(name?: string) {
  if (!name) return false
  const session = getSession()
  const model = session && modelCatalog(session).snapshot().models.find(item => item.id === name)
  return model?.pdf ?? site.pdfModels.has(name)
}

export function usePdfSupport(name?: string) {
  const session = getSession()
  return useSyncExternalStore(session ? modelCatalog(session).subscribe : noSubscription, () => supportsPdf(name))
}

export const noImages = "当前模型不支持图片，请切换模型或移除图片。"
