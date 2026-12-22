import { site } from "@/config/site"
import type { OAuthProfile, Session } from "@/lib/types"
import { isApiKey } from "./parse-hash"

const profileKey = "new-api-chat:oauth:profile"

// 只用本次授权验证过的 sub 建立账号。显示名和邮箱不参与账号识别。
export function field(value: unknown, limit: number) {
  if (typeof value !== "string") return
  const text = value.trim()
  if (text && text.length <= limit && !isApiKey(text) && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)) return text
}

export function profileFrom(value: unknown): OAuthProfile | undefined {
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
