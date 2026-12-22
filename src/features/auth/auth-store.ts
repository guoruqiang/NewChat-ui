import { manualApiBase, site } from "@/config/site"
import { verifyApiKey } from "@/lib/api/http"
import { serverDetail } from "@/lib/api/errors"
import { clearChatStorage } from "@/lib/storage"
import { ApiError, type AuthStore, type Session } from "@/lib/types"
import { isApiKey, parseHash } from "./parse-hash"
import { authorizationUrl, authorizePreset, clearPendingOAuth, exchangeOAuthCode, setBalanceAccess, transferBalanceAccess, type BalanceAccess } from "./oauth"
import { fingerprint, forgetOAuthKeys, HistoryMigrationError, restoreOAuthKeys, storeCredentials } from "./oauth-keys"
import { restoreOAuthProfile, saveOAuthProfile } from "./oauth-profile"
import { anySignal } from "@/lib/compat"

const keyName = () => `new-api-chat:${site.apiBase}:apiKey`
const draftName = () => `new-api-chat:${site.apiBase}:draft`
const notices = {
  invalid: "登录链接无效或接口地址不匹配，请重新登录。",
  expired: "登录已失效，请重新登录。",
  expiredModels: "登录已失效，获取模型列表失败。请检查 API 密钥和分组设置后重新登录。",
  invalidOAuth: "授权已过期或与本次登录不匹配，请重新登录。",
  deniedOAuth: "已取消授权。你可以重新登录或手动输入 API 密钥。",
  failedOAuth: "授权登录失败，请检查服务配置或手动输入 API 密钥。",
  modelsOAuth: "获取模型列表失败，请检查 API 密钥是否有效、分组是否正确。",
  emptyOAuth: "没有可用的 API 密钥，请在 New API 控制台创建 API 密钥后重新登录。",
  historyOAuth: "旧对话未能复制到授权账号，原记录已保留。请检查浏览器存储空间和权限后重新登录。",
}
const listeners = new Set<() => void>()
let session: Session | null = null
let notice: keyof typeof notices | null = null
let noticeDetail = ""
let loginVersion = 0
let presetAttempt: AbortController | undefined

function beginLogin() {
  presetAttempt?.abort()
  presetAttempt = undefined
  return ++loginVersion
}

export function isAuthorizingPreset() {
  return presetAttempt !== undefined
}

function update(next: Session | null, reason: keyof typeof notices | null = null, detail = "") {
  if (session && session !== next) setBalanceAccess(session, undefined)
  saveOAuthProfile(next)
  session = next
  notice = reason
  noticeDetail = detail
  listeners.forEach((listener) => listener())
  return session
}

export function getAuthNotice() {
  return notice && notices[notice] + noticeDetail
}

export function isSessionExpired() {
  return notice === "expired" || notice === "expiredModels"
}

export function getOAuthDraft() {
  if (!notice?.endsWith("OAuth")) return null
  try {
    return sessionStorage.getItem(draftName())
  } catch {
    return null
  }
}

// 每个部署地址只有一份活动凭据。默认地址沿用旧格式，自定义地址与新输入的 API 密钥一起写入。
function credentials(apiBase: string, apiKey: string) {
  return apiBase === site.apiBase ? apiKey : JSON.stringify({ apiBase, apiKey })
}

function readCredentials(saved: string | null) {
  if (isApiKey(saved)) return { apiBase: site.apiBase, apiKey: saved }
  if (!site.allowApiBaseEdit || !saved) return null
  try {
    const { apiBase, apiKey } = JSON.parse(saved)
    if (isApiKey(apiKey) && manualApiBase(apiBase) === apiBase) return { apiBase, apiKey }
  } catch { /* 失效的本机设置不参与登录 */ }
  return null
}

// 另一标签页可能已经退出或登录了新账号。
export function ownsSavedKey(current: Session) {
  return localStorage.getItem(keyName()) === credentials(current.apiBase, current.apiKey)
}

function removeKey(current: Session) {
  if (ownsSavedKey(current)) {
    forgetOAuthKeys(current)
    localStorage.removeItem(keyName())
  }
}

export function expireSession(current: Session, source?: "models", error?: ApiError) {
  if (current !== session) return
  removeKey(current)
  update(null, source === "models" ? "expiredModels" : "expired", error && serverDetail(error))
}

async function createSession(apiKey: string, apiBase: string): Promise<Session> {
  const accountId = await fingerprint(apiBase, apiKey)
  return { apiBase, apiKey, accountId }
}

export async function signInWithApiKey(input: string, signal: AbortSignal, draft?: string, address = site.apiBase) {
  const apiKey = input.trim()
  if (!isApiKey(apiKey)) throw new TypeError("API 密钥格式无效")
  await verifyAndSave({ apiKey, base: manualApiBase(address) }, signal, beginLogin(), draft)
}

async function verifyAndSave(
  login: { apiKey: string; base: string } | { keys: string[]; profile?: Session["profile"]; balanceAccess?: BalanceAccess },
  signal: AbortSignal, version: number, draft?: string,
) {
  const currentSite = site
  const previous = localStorage.getItem(keyName())
  function checkCurrent() {
    signal.throwIfAborted()
    if (version !== loginVersion || currentSite !== site || previous !== localStorage.getItem(keyName())) {
      throw new Error("登录状态已变更")
    }
  }
  let candidate: Session
  if ("keys" in login) {
    const { chooseOAuthKey } = await import("./oauth-probe")
    checkCurrent()
    candidate = await chooseOAuthKey(login.keys, login.profile, signal, checkCurrent)
    setBalanceAccess(candidate, login.balanceAccess)
  } else {
    candidate = await createSession(login.apiKey, login.base)
    checkCurrent()
    await verifyApiKey(candidate, signal)
  }
  checkCurrent()

  // 只恢复访客输入的文字，不把已登录账号的草稿带到另一个账号。
  if (!session && draft) sessionStorage.setItem(draftName(), draft)
  else sessionStorage.removeItem(draftName())
  clearPendingOAuth()
  storeCredentials(keyName(), credentials(candidate.apiBase, candidate.apiKey), candidate)
  update(candidate)
}

export async function switchOAuthKey(current: Session, index: number, signal: AbortSignal) {
  const currentSite = site
  if (session !== current || !current.keyId || localStorage.getItem(keyName()) !== current.apiKey) {
    throw new Error("登录状态已变更")
  }
  const version = beginLogin()
  const { verifyOAuthSwitch } = await import("./oauth-probe")
  const next = await verifyOAuthSwitch(current, index, anySignal([signal, AbortSignal.timeout(15_000)]))
  signal.throwIfAborted()
  if (version !== loginVersion || session !== current || site !== currentSite ||
    localStorage.getItem(keyName()) !== current.apiKey) throw new Error("登录状态已变更")
  storeCredentials(keyName(), next.apiKey, next, true)
  transferBalanceAccess(current, next)
  update(next)
}

export async function completeOAuth(params: URLSearchParams) {
  const version = beginLogin()
  const currentSite = site
  let verifying = false
  try {
    const signal = AbortSignal.timeout(30_000)
    const result = await exchangeOAuthCode(params, signal)
    if (version !== loginVersion || site !== currentSite) return
    if (result.error) {
      update(null, result.error)
      return
    }
    const draft = sessionStorage.getItem(draftName()) ?? undefined
    verifying = true
    await verifyAndSave(result, signal, version, draft)
  } catch (error) {
    if (version === loginVersion && site === currentSite) {
      if (error instanceof HistoryMigrationError) update(null, "historyOAuth")
      else if (verifying && error instanceof ApiError) update(null, "modelsOAuth", serverDetail(error))
      else update(null, "failedOAuth")
    }
  }
}

// 只有预设登录可以在授权失败后自动继续。新登录、退出和其他标签页的换号均优先。
async function tryPresetOAuth(version: number) {
  const currentSite = site
  const previous = localStorage.getItem(keyName())
  const current = () => version === loginVersion && site === currentSite && previous === localStorage.getItem(keyName())
  const attempt = new AbortController()
  presetAttempt = attempt
  try {
    const signal = anySignal([attempt.signal, AbortSignal.timeout(5000)])
    const result = await authorizePreset(signal, current)
    if (!current()) return "superseded"
    if (!result.error) {
      const draft = sessionStorage.getItem(draftName()) ?? undefined
      await verifyAndSave(result, signal, version, draft)
      return "signedIn"
    }
  } catch {
    // 被拒绝、没有回调、换码或密钥验证失败，均可使用已校验过地址的原预设。
  } finally {
    if (presetAttempt === attempt) presetAttempt = undefined
  }
  return current() ? "fallback" : "superseded"
}

export async function redirectToOAuth(navigation: "assign" | "replace") {
  const version = beginLogin()
  try {
    const url = await authorizationUrl()
    if (version !== loginVersion) return false
    location[navigation](url)
    return true
  } catch {
    if (version === loginVersion) update(null, "failedOAuth")
    return false
  }
}

export const authStore: AuthStore = {
  getSession: () => session,
  async bootstrap(hash = location.hash) {
    const version = beginLogin()
    const link = parseHash(hash, site.apiBase)
    if (link.kind !== "none") {
      // 在任何异步操作和存储访问之前清理登录片段，包括同页切换链接的情况。
      history.replaceState(history.state, "", location.pathname + location.search)
      if (link.kind === "invalid") return update(null, "invalid")
      clearPendingOAuth()
      if (site.oauthOnPreset && !hash.startsWith("#/?")) {
        if (await tryPresetOAuth(version) !== "fallback") return session
      }
      storeCredentials(keyName(), link.apiKey)
    }
    const saved = localStorage.getItem(keyName())
    const login = readCredentials(saved)
    if (!login) return update(null)
    const candidate = await createSession(login.apiKey, login.apiBase)
    if (link.kind === "none") await restoreOAuthKeys(candidate)
    // 切换账号或退出时，较早开始的异步登录不能重新激活旧会话。
    if (version !== loginVersion || localStorage.getItem(keyName()) !== saved) return session
    if (link.kind === "none") {
      const profile = restoreOAuthProfile(candidate)
      if (profile) candidate.profile = profile
    }
    return update(candidate)
  },
  async signOut(options) {
    const current = session
    if (current && options?.clearLocalData) await clearChatStorage(current.accountId)
    if (current !== session) return
    beginLogin()
    if (current) removeKey(current)
    clearPendingOAuth()
    sessionStorage.removeItem(draftName())
    update(null)
  },
  redirectToLogin(draft) {
    if (!site.hasLoginRedirect) return
    try {
      if (draft !== undefined) sessionStorage.setItem(draftName(), draft)
      if (!site.oauth) {
        location.assign(site.loginUrl)
        return
      }
      void redirectToOAuth("assign")
    } catch {
      update(null, "failedOAuth")
    }
  },
  takeDraft() {
    if (!session) return null
    const draft = sessionStorage.getItem(draftName())
    sessionStorage.removeItem(draftName())
    return draft
  },
  subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
