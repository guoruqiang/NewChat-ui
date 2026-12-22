import { site } from "@/config/site"
import type { OAuthProfile, Session } from "@/lib/types"
import { isApiKey } from "./parse-hash"
import { anySignal } from "@/lib/compat"

type OAuth = NonNullable<typeof site.oauth>
const profileKey = "new-api-chat:oauth:profile"

// 只用本次授权验证过的 sub 建立账号。显示名和邮箱不参与账号识别。
function field(value: unknown, limit: number) {
  if (typeof value !== "string") return
  const text = value.trim()
  if (text && text.length <= limit && !isApiKey(text) && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)) return text
}

function profileFrom(value: unknown): OAuthProfile | undefined {
  if (!value || typeof value !== "object") return
  const claims = value as Record<string, unknown>
  const sub = field(claims.sub, 255)
  if (!sub || claims.sub !== sub) return
  return {
    sub,
    preferred_username: field(claims.preferred_username, 128),
    name: field(claims.name, 128),
    email: field(claims.email, 320),
  }
}

function decode(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("授权资料格式错误")
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))
}

function decodeJSON(value: string) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(value)))
}

const options = { credentials: "omit", cache: "no-store", redirect: "error" } as const

// 二开版 New API 的换码响应已包含资料。公钥只从配置的授权服务读取，不跟随令牌里的地址。
async function verifyProfile(jwt: string, oauth: OAuth, signal: AbortSignal) {
  if (jwt.length > 16384) return
  const parts = jwt.split(".")
  if (parts.length !== 3) return
  const [head, body, signature] = parts
  const header = decodeJSON(head)
  if (header?.alg !== "RS256" || !field(header.kid, 256) || header.crit !== undefined) return
  const response = await fetch(oauth.base + "/oauth2/jwks", { ...options, signal })
  if (!response.ok) return
  const { keys } = await response.json()
  if (!Array.isArray(keys)) return
  const jwk = keys.find(key => key?.kid === header.kid && key.kty === "RSA" &&
    key.alg === "RS256" && key.use === "sig")
  if (!jwk) return
  const algorithm = "RSASSA-PKCS1-v1_5"
  const key = await crypto.subtle.importKey("jwk", jwk, { name: algorithm, hash: "SHA-256" }, false, ["verify"])
  if (!await crypto.subtle.verify(algorithm, key, decode(signature), new TextEncoder().encode(head + "." + body))) return

  const claims = decodeJSON(body)
  const now = Date.now() / 1000
  // New API 显式设置服务地址时以该地址为签发方，未设置时使用授权服务的源。
  if (![oauth.base, new URL(oauth.base).origin, site.apiBase].includes(claims?.iss) ||
    claims.aud !== oauth.clientId || (claims.azp !== undefined && claims.azp !== oauth.clientId) ||
    !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) ||
    claims.iat > now + 60 || claims.iat >= claims.exp) return
  return profileFrom(claims)
}

export async function fetchOAuthProfile(oauth: OAuth, access: string, idToken: unknown, signal: AbortSignal) {
  try {
    const timeout = anySignal([signal, AbortSignal.timeout(3500)])
    if (idToken !== undefined) {
      if (typeof idToken !== "string") return
      return await verifyProfile(idToken, oauth, timeout)
    }
    const response = await fetch(oauth.base + "/oauth2/userinfo", {
      ...options, signal: timeout, headers: { Authorization: `Bearer ${access}` },
    })
    if (response.ok) return profileFrom(await response.json())
  } catch {
    // 资料接口不可用时仍可验证聊天密钥并登录。
  }
}

export function restoreOAuthProfile(session: Session) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(profileKey) ?? "null")
    if (site.oauth && saved?.accountId === session.accountId &&
      saved.base === site.oauth.base && saved.clientId === site.oauth.clientId) {
      return profileFrom(saved.profile)
    }
  } catch {
    // 浏览器禁止使用标签页存储时跳过恢复。
  }
}

export function saveOAuthProfile(session: Session | null) {
  try {
    if (!site.oauth || !session?.profile) {
      sessionStorage.removeItem(profileKey)
      return
    }
    const { clientId, base } = site.oauth
    sessionStorage.setItem(profileKey, JSON.stringify({
      accountId: session.accountId, clientId, base, profile: session.profile,
    }))
  } catch {
    // 当前页仍然可以使用刚取得的资料。
  }
}
