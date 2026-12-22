import { countLabel, translate } from "@/i18n"
import { gptVersion } from "@/config/models"
import { site } from "@/config/site"
import { verifyApiKey } from "@/lib/api/http"
import { ApiError, type OAuthProfile, type Session } from "@/lib/types"
import { isApiKey } from "./parse-hash"
import { anySignal } from "@/lib/compat"

type Entry = {
  apiKey: string
  id: string
  summary?: { rank: number; count: number } | "failed" | "timeout"
}
type KeyList = { entries: Entry[]; owner?: string; scope: string; remember: boolean; total: number }
const lists = new WeakMap<Session, KeyList>()
const storageName = () => `new-api-chat:${site.apiBase}:oauthKeys`
const preference = (scope: string) => `new-api-chat:${scope}:preferredKey`

export async function fingerprint(...parts: string[]) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)))
  return Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function entriesFor(keys: string[], base: string) {
  return Promise.all(keys.map(async apiKey => ({ apiKey, id: await fingerprint(base, apiKey) })))
}

function candidateFor(entry: Entry, list: KeyList, profile?: OAuthProfile): Session {
  return {
    apiBase: site.apiBase, apiKey: entry.apiKey, keyId: entry.id,
    accountId: list.owner ?? entry.id, profile,
  }
}

// 只检查模型接口，不对候选密钥发起对话或查询余额。模型列表由登录后的目录直接复用。
async function inspect(entry: Entry, candidate: Session, signal: AbortSignal) {
  try {
    const models = await verifyApiKey(candidate, signal)
    signal.throwIfAborted()
    if (!models.length) throw new ApiError("model", "这把密钥没有可用的对话模型。")
    const gpt = models.filter(model => gptVersion(model.id)).length
    const rank = gpt === models.length ? 0 : gpt ? 1 : 2
    entry.summary = { rank, count: models.length }
    return rank
  } catch (error) {
    if (!signal.aborted) entry.summary = "failed"
    else if (signal.reason?.name === "TimeoutError") entry.summary = "timeout"
    throw error
  }
}

export async function chooseOAuthKey(
  keys: string[], profile: OAuthProfile | undefined, signal: AbortSignal, check: () => void,
) {
  const { apiBase, oauth } = site
  if (!oauth) throw new Error("授权配置已变更")
  const entries = await entriesFor(keys, apiBase)
  const identity = [apiBase, oauth.base, oauth.clientId]
  const owner = profile && await fingerprint("oauth", ...identity, profile.sub)
  // 无用户资料时只在相同的授权密钥集合里记住偏好，不合并不同密钥的历史。
  const scope = owner ?? await fingerprint("keys", ...identity, ...entries.map(item => item.id).sort())
  check()
  const list: KeyList = { entries, owner, scope, remember: false, total: entries.length }
  const saved = localStorage.getItem(preference(scope))
  const preferred = entries.find(item => item.id === saved)
  let best: { session: Session; rank: number } | undefined
  let failure: unknown
  const queue = entries.filter(item => item !== preferred)
  const batches = preferred ? [[preferred]] : []
  while (queue.length) batches.push(queue.splice(0, 3))
  // 先单独验证手选项，其余每批最多三把。同级按服务端顺序选，慢请求不会改变优先级。
  for (const batch of batches) {
    check()
    const results = await Promise.allSettled(batch.map(async item => {
      const session = candidateFor(item, list, profile)
      const timeout = entries.length === 1 ? signal : anySignal([signal, AbortSignal.timeout(3500)])
      return { session, rank: await inspect(item, session, timeout) }
    }))
    check()
    for (const result of results) {
      if (result.status === "rejected") {
        failure ??= result.reason
      } else if (!best || result.value.rank < best.rank) {
        best = result.value
      }
    }
    if (best && (best.rank === 0 || best.session.keyId === preferred?.id)) break
  }
  if (!best) throw failure ?? new ApiError("model", "没有可用的 API 密钥。")
  if (owner) {
    const { migrateOAuthHistory } = await import("./oauth-history")
    check()
    try {
      await migrateOAuthHistory(owner, entries.map(item => item.id), signal)
    } catch {
      check()
      throw new HistoryMigrationError()
    }
    check()
  }
  lists.set(best.session, list)
  return best.session
}

export class HistoryMigrationError extends Error {}

// 当前密钥沿用旧版存储位置。其余密钥默认只存在页面内存，选择偏好只存摘要。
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

function matchesLogin(session: Session, list: KeyList) {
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
    remember: list.remember, shared: !!list.owner,
    selected: list.entries.findIndex(entry => entry.id === session.keyId),
    items: list.entries.map(({ apiKey, summary }, index) => ({
      label: translate("密钥 {n}", { n: index + 1 }) + (apiKey.length > 10 ? " · ••••" + apiKey.slice(-4) : ""),
      summary: summary === "failed" ? translate("验证未通过") : summary === "timeout" ? translate("验证超时") :
        summary && translate((["仅 GPT", "含 GPT", "其他系列"] as const)[summary.rank]) + " · " +
          countLabel(summary.count, "1 个模型", "{n} 个模型"),
    })),
  }
}

// 登录找到首选后停止探测，用户展开列表时再补齐剩余密钥的说明。
export async function loadKeySummaries(session: Session, signal: AbortSignal, refresh: () => void) {
  const list = lists.get(session)
  if (!list || session.apiBase !== site.apiBase) return
  const queue = list.entries.filter(item => !item.summary)
  while (queue.length && !signal.aborted) {
    await Promise.allSettled(queue.splice(0, 3).map(async item => {
      const timeout = anySignal([signal, AbortSignal.timeout(5000)])
      try {
        await inspect(item, candidateFor(item, list), timeout)
      } finally {
        if (!signal.aborted) refresh()
      }
    }))
  }
}

export function rememberOAuthKeys(session: Session, remember: boolean) {
  const list = lists.get(session)
  if (!list || list.entries.length < 2 || !matchesLogin(session, list)) {
    throw new Error("登录状态已变更")
  }
  localStorage.setItem(storageName(), serialize(session, { ...list, remember }))
  list.remember = remember
}

export async function verifyOAuthSwitch(current: Session, index: number, signal: AbortSignal) {
  const list = lists.get(current)
  const entry = list?.entries[index]
  if (!entry || !list || !matchesLogin(current, list)) throw new Error("登录状态已变更")
  signal.throwIfAborted()
  const next = candidateFor(entry, list, current.profile)
  await inspect(entry, next, signal)
  if (!matchesLogin(current, list)) throw new Error("登录状态已变更")
  lists.set(next, list)
  return next
}
