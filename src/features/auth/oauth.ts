import { site } from "@/config/site"
import { readData } from "@/lib/api/http"
import type { Session } from "@/lib/types"
import { fetchOAuthProfile } from "./oauth-profile"
import { isApiKey } from "./parse-hash"

const pendingKey = "new-api-chat:oauth:pending"
const maxAge = 10 * 60 * 1000
const requestedScopes = "openid profile email balance:read tokens:read"
export type BalanceAccess = {
  access: string
  oauth: NonNullable<typeof site.oauth>
  expiresAt: number
}
const balanceAccessBySession = new WeakMap<Session, BalanceAccess>()

export function setBalanceAccess(session: Session, access?: BalanceAccess) {
  if (access) balanceAccessBySession.set(session, access)
  else balanceAccessBySession.delete(session)
}

export function transferBalanceAccess(from: Session, to: Session) {
  setBalanceAccess(to, balanceAccessBySession.get(from))
}

// 仅在密钥用量接口没有返回用户额度时调用。授权过期不代表聊天密钥已失效。
export async function readOAuthQuota(session: Session) {
  const grant = balanceAccessBySession.get(session)
  if (!grant || grant.oauth !== site.oauth || session.apiBase !== site.apiBase) return
  if (grant.expiresAt <= Date.now()) {
    balanceAccessBySession.delete(session)
    return
  }
  try {
    const response = await fetch(grant.oauth.base + "/api/v1/oauth/balance", {
      credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${grant.access}` },
    })
    if (response.status === 401 || response.status === 403) balanceAccessBySession.delete(session)
    if (!response.ok) return
    const data = await readData<{ quota?: unknown }>(response)
    if (grant === balanceAccessBySession.get(session) && grant.oauth === site.oauth &&
      typeof data?.quota === "number" && Number.isFinite(data.quota)) return data.quota
  } catch {
    // 授权服务不可用时，仍可查看令牌额度。
  }
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

export function clearPendingOAuth() {
  sessionStorage.removeItem(pendingKey)
}

function newAuthorization() {
  const { oauth, apiBase } = site
  if (!oauth) throw new Error("未启用授权登录。")
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  return { ...oauth, apiBase, verifier, state, startedAt: Date.now() }
}

type Authorization = ReturnType<typeof newAuthorization>

async function buildAuthorizationUrl(pending: Authorization) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier))
  const url = new URL(pending.base + "/oauth2/auth")
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: pending.clientId,
    redirect_uri: pending.redirectUri,
    scope: requestedScopes,
    state: pending.state,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
  }).toString()
  return url
}

export async function authorizationUrl() {
  const pending = newAuthorization()
  sessionStorage.setItem(pendingKey, JSON.stringify(pending))
  return (await buildAuthorizationUrl(pending)).href
}

// 在加载站点配置之前清理回调，避免刷新后重复使用授权码。
export function takeOAuthCallback() {
  if (location.pathname !== "/oauth/callback") return null
  const params = new URLSearchParams(location.search)
  history.replaceState(history.state, "", "/")
  return params
}

export async function exchangeOAuthCode(params: URLSearchParams, signal: AbortSignal) {
  const raw = sessionStorage.getItem(pendingKey)
  clearPendingOAuth()
  if (!raw) return { error: "invalidOAuth" } as const
  return exchangeCode(JSON.parse(raw), params, signal)
}

const presetFrame = "data-chat-preset-oauth"
const presetCallback = "chat-preset-oauth-callback"

// 只有同源回调页能访问父页中的 frameElement。直接通知发起本次请求的元素，
// 不在子页面初始化聊天、不向外层控制台广播授权码。
export function handlePresetFrame(params: URLSearchParams | null) {
  const frame = window.frameElement
  if (!frame?.hasAttribute(presetFrame)) return false
  if (params) frame.dispatchEvent(new CustomEvent(presetCallback, { detail: params.toString() }))
  return true
}

async function waitForPresetCallback(url: URL, signal: AbortSignal) {
  signal.throwIfAborted()
  const frame = document.createElement("iframe")
  frame.hidden = true
  frame.referrerPolicy = "no-referrer"
  frame.setAttribute(presetFrame, "")
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin")
  frame.src = url.href
  try {
    return await new Promise<URLSearchParams>((resolve, reject) => {
      frame.addEventListener(presetCallback, event => {
        resolve(new URLSearchParams((event as CustomEvent<string>).detail))
      }, { once: true })
      frame.onerror = () => reject(new Error("无法加载授权页。"))
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      document.body.append(frame)
    })
  } finally {
    frame.remove()
  }
}

// 预设密钥始终留在聊天页。后台授权的 state 和 PKCE 也只保存在这次调用中。
export async function authorizePreset(signal: AbortSignal, isCurrent: () => boolean) {
  const pending = newAuthorization()
  const url = await buildAuthorizationUrl(pending)
  url.searchParams.set("prompt", "none")
  const params = await waitForPresetCallback(url, signal)
  if (!isCurrent()) return { error: "invalidOAuth" } as const
  return exchangeCode(pending, params, signal)
}

async function exchangeCode(pending: Authorization, params: URLSearchParams, signal: AbortSignal) {
  const { oauth, apiBase } = site
  if (!oauth) return { error: "invalidOAuth" } as const
  signal.throwIfAborted()
  const age = Date.now() - pending?.startedAt
  if (
    pending?.apiBase !== apiBase || pending.clientId !== oauth.clientId ||
    pending.base !== oauth.base || pending.redirectUri !== oauth.redirectUri ||
    !Number.isFinite(age) || age < 0 || age > maxAge ||
    typeof pending.verifier !== "string" || !pending.verifier ||
    params.getAll("state").length !== 1 || !params.get("state") || params.get("state") !== pending.state
  ) return { error: "invalidOAuth" } as const

  if (params.has("error")) {
    return { error: params.get("error") === "access_denied" ? "deniedOAuth" : "failedOAuth" } as const
  }
  const code = params.get("code")
  if (!code || params.getAll("code").length !== 1) return { error: "invalidOAuth" } as const

  const options = { credentials: "omit", redirect: "error", cache: "no-store", signal } as const
  const res = await fetch(oauth.base + "/oauth2/token", {
    ...options,
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: oauth.clientId,
      redirect_uri: oauth.redirectUri,
      code_verifier: pending.verifier,
      code,
    }),
  })
  if (!res.ok) return { error: "failedOAuth" } as const
  const token = await res.json()
  const issuedAt = Date.now()
  if (!token || typeof token.access_token !== "string" || !token.access_token ||
    token.token_type?.toLowerCase() !== "bearer" || site.apiBase !== apiBase || site.oauth !== oauth) {
    return { error: "failedOAuth" } as const
  }

  const scopes = new Set((typeof token.scope === "string" ? token.scope : requestedScopes).split(/\s+/))
  if (!scopes.has("tokens:read")) return { error: "failedOAuth" } as const
  // OAuth 访问令牌仅发往授权服务，绝不写入浏览器存储。
  const response = await fetch(oauth.base + "/api/v1/oauth/tokens", {
    ...options,
    headers: { Authorization: `Bearer ${token.access_token}` },
  })
  if (!response.ok || site.oauth !== oauth) return { error: "failedOAuth" } as const
  const data = await readData<Array<{ token: string }>>(response)
  if (!Array.isArray(data)) return { error: "failedOAuth" } as const
  const keys = [...new Set(data.map((item) => item?.token).filter(isApiKey))]
  if (!keys.length) return { error: "emptyOAuth" } as const
  const profile = scopes.has("openid")
    ? await fetchOAuthProfile(oauth, token.access_token, token.id_token, signal)
    : undefined
  if (signal.aborted || site.oauth !== oauth || site.apiBase !== apiBase) return { error: "invalidOAuth" } as const
  if (profile && !scopes.has("email")) delete profile.email
  if (profile && !scopes.has("profile")) {
    delete profile.preferred_username
    delete profile.name
  }
  const balanceAccess = scopes.has("balance:read") && Number.isFinite(token.expires_in) && token.expires_in > 0
    ? { access: token.access_token as string, oauth, expiresAt: issuedAt + token.expires_in * 1000 }
    : undefined
  return { keys, profile, balanceAccess } as const
}
