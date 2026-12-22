import { site } from "@/config/site"
import { readData } from "@/lib/api/http"
import { anySignal } from "@/lib/compat"
import { requestedScopes, type Authorization } from "./oauth"
import { field, profileFrom } from "./oauth-profile"
import { isApiKey } from "./parse-hash"

// 只在授权回调后使用，按需加载，不进首屏。
type OAuth = NonNullable<typeof site.oauth>
const maxAge = 10 * 60 * 1000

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

export async function exchangeCode(pending: Authorization, params: URLSearchParams, signal: AbortSignal) {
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
