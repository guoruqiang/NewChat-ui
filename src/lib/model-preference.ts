import { createContext, useContext, useState } from "react"
import { site } from "@/config/site"
import type { ModelInfo } from "@/lib/types"

export const ModelPreference = createContext<{ preferred: string | null; remember(id: string): void } | null>(null)

export function useStoredModel(accountId: string) {
  const storageKey = `new-api-chat:${accountId}:model`
  function read() {
    try {
      return localStorage.getItem(storageKey)
    } catch {
      return null
    }
  }
  const [selection, setSelection] = useState(() => ({ storageKey, id: read() }))
  // 同账号切换密钥时保留线程和草稿，仅重读该密钥的模型偏好。
  if (selection.storageKey !== storageKey) setSelection({ storageKey, id: read() })

  function remember(id: string) {
    setSelection({ storageKey, id })
    try {
      localStorage.setItem(storageKey, id)
    } catch {
      // 浏览器限制存储时，选择器仍能在本页切换模型。
    }
  }

  return { preferred: selection.id, remember }
}

export function useModelPreference(models: ModelInfo[]) {
  const preference = useContext(ModelPreference)
  if (!preference) throw new Error("模型偏好未挂载。")
  const { preferred, remember } = preference
  const selected = models.find(({ id }) => id === preferred)
    ?? models.find(({ id }) => id === site.defaultModel)
    ?? models[0]
  return { selected, remember }
}
