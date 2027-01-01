import { gptVersion } from "@/config/models"
import { site } from "@/config/site"
import { verifyApiKey } from "@/lib/api/http"
import { anySignal } from "@/lib/compat"
import { ApiError, type OAuthProfile, type Session } from "@/lib/types"
import { candidateFor, entriesFor, fingerprint, HistoryMigrationError, keepsKeys, lists, matchesLogin, preference, type Entry, type KeyList } from "./oauth-keys"

// 只在授权登录、切换密钥和展开密钥列表时使用，按需加载，不进首屏。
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
  const list: KeyList = { entries, owner, scope, remember: keepsKeys(scope), total: entries.length }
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
