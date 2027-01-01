import { countLabel, translate } from "@/i18n"
import { site } from "@/config/site"
import type { OAuthProfile, Session } from "@/lib/types"
import { isApiKey } from "./parse-hash"

export type Entry = {
  apiKey: string
  id: string
  summary?: { rank: number; count: number } | "failed" | "timeout"
}
export type KeyList = { entries: Entry[]; owner?: string; scope: string; remember: boolean; total: number }
export const lists = new WeakMap<Session, KeyList>()
const storageName = () => `new-api-chat:${site.apiBase}:oauthKeys`
export const preference = (scope: string) => `new-api-chat:${scope}:preferredKey`
// 默认在本机记住全部密钥。只记下用户关闭过，以后登录仍保持关闭。
const choiceName = (scope: string) => `new-api-chat:${scope}:rememberKeys`
export const keepsKeys = (scope: string) => localStorage.getItem(choiceName(scope)) !== "off"

export async function fingerprint(...parts: string[]) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)))
  return Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function entriesFor(keys: string[], base: string) {
  return Promise.all(keys.map(async apiKey => ({ apiKey, id: await fingerprint(base, apiKey) })))
}

export function candidateFor(entry: Entry, list: KeyList, profile?: OAuthProfile): Session {
  return {
    apiBase: site.apiBase, apiKey: entry.apiKey, keyId: entry.id,
    accountId: list.owner ?? entry.id, profile,
  }
}

export class HistoryMigrationError extends Error {}

// 当前密钥沿用旧版存储位置。用户关闭后，其余密钥只存在页面内存。选择偏好只存摘要。
function serialize(session: Session, list: KeyList) {
  return JSON.stringify({
    base: site.oauth?.base, client: site.oauth?.clientId, active: session.keyId,
    owner: list.owner, scope: list.scope, total: list.total,
    keys: list.remember ? list.entries.map(item => item.apiKey) : undefined,
  })
}

export function storeCredentials(name: string, value: string, current?: Session, selected = false) {
  const list = current && lists.get(current)
  const key = storageName()
  const previous = localStorage.getItem(key)
  const choice = selected && list ? preference(list.scope) : undefined
  const previousChoice = choice && localStorage.getItem(choice)
  if (current && list) localStorage.setItem(key, serialize(current, list))
  else localStorage.removeItem(key)
  try {
    if (choice && current?.keyId) localStorage.setItem(choice, current.keyId)
    localStorage.setItem(name, value)
  } catch (error) {
    if (choice) {
      if (previousChoice) localStorage.setItem(choice, previousChoice)
      else localStorage.removeItem(choice)
    }
    if (previous === null) localStorage.removeItem(key)
    else localStorage.setItem(key, previous)
    throw error
  }
}

export function forgetOAuthKeys(session: Session) {
  lists.delete(session)
  localStorage.removeItem(storageName())
}

export function matchesLogin(session: Session, list: KeyList) {
  if (session.apiBase !== site.apiBase || !site.oauth ||
    localStorage.getItem(`new-api-chat:${site.apiBase}:apiKey`) !== session.apiKey) return false
  const saved = JSON.parse(localStorage.getItem(storageName()) ?? "null")
  return saved?.active === session.keyId && saved.scope === list.scope &&
    saved.base === site.oauth.base && saved.client === site.oauth.clientId && !!saved.keys === list.remember
}

export async function restoreOAuthKeys(session: Session) {
  if (session.apiBase !== site.apiBase || !site.oauth) return
  const raw = localStorage.getItem(storageName())
  if (!raw) return
  try {
    const data = JSON.parse(raw)
    const digest = /^[a-f0-9]{16}$/
    if (data.base !== site.oauth.base || data.client !== site.oauth.clientId || data.active !== session.accountId ||
      typeof data.scope !== "string" || !digest.test(data.scope) || data.owner !== undefined && data.owner !== data.scope ||
      !Number.isSafeInteger(data.total) || data.total < 1) return
    const remember = Array.isArray(data.keys) && data.keys.length === data.total &&
      data.keys.every(isApiKey) && data.keys.includes(session.apiKey)
    const entries = await entriesFor(remember ? data.keys : [session.apiKey], session.apiBase)
    if (raw !== localStorage.getItem(storageName())) return
    session.keyId = session.accountId
    session.accountId = data.owner ?? session.keyId
    lists.set(session, { entries, remember, scope: data.scope, owner: data.owner, total: data.total })
  } catch { /* 无法确认所属账号时只恢复当前密钥。 */ }
}

export function oauthKeyOptions(session: Session) {
  const list = lists.get(session)
  if (!list || list.total < 2) return
  return {
    remember: keepsKeys(list.scope), shared: !!list.owner,
    // 刷新前没有保存其他密钥，现在已经无法补存。
    missing: list.entries.length < list.total,
    selected: list.entries.findIndex(entry => entry.id === session.keyId),
    items: list.entries.map(({ apiKey, summary }, index) => ({
      label: translate("密钥 {n}", { n: index + 1 }) + (apiKey.length > 10 ? " · ••••" + apiKey.slice(-4) : ""),
      summary: summary === "failed" ? translate("验证未通过") : summary === "timeout" ? translate("验证超时") :
        summary && translate((["仅 GPT", "含 GPT", "其他系列"] as const)[summary.rank]) + " · " +
          countLabel(summary.count, "1 个模型", "{n} 个模型"),
    })),
  }
}

export function rememberOAuthKeys(session: Session, remember: boolean) {
  const list = lists.get(session)
  if (!list || !matchesLogin(session, list)) throw new Error("登录状态已变更")
  if (list.entries.length === list.total) {
    localStorage.setItem(storageName(), serialize(session, { ...list, remember }))
    list.remember = remember
  }
  if (remember) localStorage.removeItem(choiceName(list.scope))
  else localStorage.setItem(choiceName(list.scope), "off")
}
