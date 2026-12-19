import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { configureSite, site } from "@/config/site"
import { testConfig } from "@/test/site"
import { apiClient } from "@/lib/api/client"
import { authStore, completeOAuth, expireSession, getAuthNotice, getOAuthDraft, signInWithApiKey } from "./auth-store"
import { authorizationUrl, exchangeOAuthCode, takeOAuthCallback } from "./oauth"

const oauthBase = "https://auth.example.test/new"
const config = { ...testConfig, oauthBase, oauthEnabled: true, oauthClientId: "public-chat" }
const request = vi.fn<typeof fetch>()

beforeEach(async () => {
  configureSite(config, location.origin)
  vi.stubGlobal("fetch", request.mockReset())
  await authStore.bootstrap("")
})
afterEach(() => configureSite(testConfig, location.origin))

async function callback() {
  const url = new URL(await authorizationUrl())
  return new URLSearchParams({ state: url.searchParams.get("state")!, code: "test-code" })
}

test("授权与聊天接口同址时仍可手动更换密钥", async () => {
  configureSite({ ...config, oauthBase: "" }, location.origin)
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "example-chat" }] }))
  await signInWithApiKey("sk-manual", new AbortController().signal)
  expect(request.mock.calls[0][0]).toBe(site.apiBase + "/v1/models")
  expect(authStore.getSession()?.apiKey).toBe("sk-manual")
})

test.each([oauthBase, ""])("授权回调只用一次，旧授权仅用于读取聊天密钥，原草稿保留 (oauthBase=%s)", async (base) => {
  configureSite({ ...config, oauthBase: base }, location.origin)
  const authBase = base || site.apiBase
  const assign = vi.fn()
  const origin = location.origin
  vi.stubGlobal("location", { origin, assign })
  try {
    authStore.redirectToLogin("未发的问题")
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce())
  } finally {
    vi.unstubAllGlobals()
    vi.stubGlobal("fetch", request)
  }
  const url = new URL(assign.mock.calls[0][0])
  expect(url.origin + url.pathname).toBe(authBase + "/oauth2/auth")
  const query = url.searchParams
  expect(Object.fromEntries(query)).toMatchObject({
    scope: "openid profile email balance:read tokens:read", client_id: "public-chat", response_type: "code",
    redirect_uri: origin + "/oauth/callback", code_challenge_method: "S256",
  })
  expect(query.has("code_verifier")).toBe(false)
  expect(query.get("state")).toMatch(/^[a-zA-Z0-9_-]{43}$/)
  history.replaceState(null, "", "/oauth/callback?code=test-code&state=" + query.get("state"))
  const params = takeOAuthCallback()!
  expect(location.href).toBe(origin + "/")
  request.mockResolvedValueOnce(Response.json({ token_type: "Bearer", access_token: "temporary-access", scope: "tokens:read" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-chat" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "example-chat" }] }))
  await completeOAuth(params)
  expect(request.mock.calls.map(([target]) => target)).toEqual([
    authBase + "/oauth2/token", authBase + "/api/v1/oauth/tokens", site.apiBase + "/v1/models",
  ])
  const [token, keys, models] = request.mock.calls.map(([, init]) => init!)
  for (const init of [token, keys, models]) {
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
  }
  expect(token.method).toBe("POST")
  const form = token.body as URLSearchParams
  expect(Object.fromEntries(form)).toMatchObject({
    grant_type: "authorization_code", client_id: "public-chat", code: "test-code",
    redirect_uri: origin + "/oauth/callback",
  })
  expect(form.has("client_secret")).toBe(false)
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier")!))
  expect(Buffer.from(digest).toString("base64url")).toBe(query.get("code_challenge"))
  expect(new Headers(keys.headers).get("Authorization")).toBe("Bearer temporary-access")
  expect(new Headers(models.headers).get("Authorization")).toBe("Bearer sk-chat")
  expect(authStore.getSession()?.apiKey).toBe("sk-chat")
  expect(authStore.takeDraft()).toBe("未发的问题")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("temporary-access")
  expect(JSON.stringify(sessionStorage)).not.toContain(form.get("code_verifier"))
  expect(await exchangeOAuthCode(params, new AbortController().signal)).toEqual({ error: "invalidOAuth" })
  expect(request).toHaveBeenCalledTimes(3)
})

test.each(["伪造", "重复", "超时", "换站", "换授权服务", "关闭", "拒绝"])("%s回调时不提交授权码", async (reason) => {
  const params = await callback()
  if (reason === "伪造") params.set("state", "wrong")
  if (reason === "重复") params.append("code", "second")
  if (reason === "超时") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000)
  if (reason === "换站") configureSite({ ...config, apiBase: "/other" }, location.origin)
  if (reason === "换授权服务") configureSite({ ...config, oauthBase: "https://other.example.test" }, location.origin)
  if (reason === "关闭") configureSite(testConfig, location.origin)
  if (reason === "拒绝") params.set("error", "access_denied")
  await completeOAuth(params)
  expect(request).not.toHaveBeenCalled()
  expect(authStore.getSession()).toBeNull()
  expect(getAuthNotice()).toContain(reason === "拒绝" ? "取消授权" : "不匹配")
})

test("授权成功但没有可用的聊天密钥时不保存访问令牌", async () => {
  sessionStorage.setItem(`new-api-chat:${site.apiBase}:draft`, "原草稿")
  request.mockResolvedValueOnce(Response.json({ access_token: "temporary", token_type: "bearer" }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
  await completeOAuth(await callback())
  expect(getAuthNotice()).toContain("创建 API 密钥")
  expect(getOAuthDraft()).toBe("原草稿")
  expect(authStore.getSession()).toBeNull()
  expect(localStorage.length).toBe(0)
})

test("仅在拿到 API 密钥后读取模型失败时提示检查分组", async () => {
  request.mockResolvedValueOnce(Response.json({ access_token: "temporary", token_type: "bearer", scope: "tokens:read" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-chat" }] }))
    .mockResolvedValueOnce(Response.json({ error: { message: "分组拒绝 sk-chat" } }, { status: 403 }))
  await completeOAuth(await callback())
  expect(getAuthNotice()).toMatch(/获取模型列表失败.*API 密钥.*分组/)
  expect(getAuthNotice()).toContain("HTTP 403 分组拒绝 [已隐藏]")
  expect(getAuthNotice()).not.toMatch(/sk-chat|temporary/)
  expect(authStore.getSession()).toBeNull()
  expect(localStorage.length).toBe(0)
  request.mockResolvedValueOnce(Response.json({ access_token: "temporary", token_type: "bearer" }))
    .mockResolvedValueOnce(Response.json({ success: false, message: "令牌交换说明不可显示" }))
  await completeOAuth(await callback())
  expect(getAuthNotice()).not.toContain("分组")
  expect(getAuthNotice()).not.toMatch(/令牌交换说明|HTTP|分组拒绝/)
})

test("授权后 HTTP 200 的模型列表明确失败时不保存返回的旧模型或密钥", async () => {
  request.mockResolvedValueOnce(Response.json({ access_token: "temporary", token_type: "bearer", scope: "tokens:read" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-offline" }] }))
    .mockResolvedValueOnce(Response.json({ status: "failed", message: "该账号没有可用模型 sk-offline", data: [{ id: site.defaultModel }] }))
  await completeOAuth(await callback())
  expect(getAuthNotice()).toContain("HTTP 200 该账号没有可用模型 [已隐藏]")
  expect(getAuthNotice()).not.toMatch(/sk-offline|temporary/)
  expect(authStore.getSession()).toBeNull()
  expect(localStorage.length).toBe(0)
})

const user = { sub: "108", preferred_username: "林晴", name: "小林", email: "lin@example.test" }

async function authorize(profile: unknown = user, extra: Record<string, unknown> = {}) {
  request.mockResolvedValueOnce(Response.json({
    token_type: "Bearer", access_token: "temporary-access", expires_in: 3600, ...extra,
  })).mockResolvedValueOnce(Response.json({ data: [{ token: "sk-chat" }] }))
    .mockResolvedValueOnce(profile instanceof Response ? profile : Response.json(profile))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "example-chat" }] }))
  await completeOAuth(await callback())
  expect(authStore.getSession()?.apiKey).toBe("sk-chat")
}

test("读取公开资料，刷新仅在当前账号和授权服务匹配时恢复，退出清理", async () => {
  await authorize({ ...user, extra: "不保存的字段" })
  expect(authStore.getSession()?.profile).toEqual(user)
  const [url, init] = request.mock.calls[2]
  expect(url).toBe(oauthBase + "/oauth2/userinfo")
  expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" })
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer temporary-access")
  expect(JSON.stringify(localStorage)).not.toMatch(/lin@example|林晴|temporary-access/)
  expect(JSON.stringify(sessionStorage)).not.toMatch(/不保存的字段|temporary-access|sk-chat/)
  const original = authStore.getSession()
  await authStore.bootstrap("")
  expect(authStore.getSession()).toEqual(original)
  await authStore.signOut()
  expect(JSON.stringify(sessionStorage)).not.toContain(user.email)
  expect(authStore.getSession()).toBeNull()
})

test.each(["更换密钥", "同密钥手动登录", "链接", "其他账号", "过期", "更换客户端", "更换授权地址"])(
  "%s 后不保留上次授权资料", async change => {
    await authorize()
    if (change === "更换密钥" || change === "同密钥手动登录") {
      request.mockResolvedValueOnce(Response.json({ data: [] }))
      await signInWithApiKey(change === "更换密钥" ? "sk-other" : "sk-chat", new AbortController().signal)
    } else if (change === "过期") {
      expireSession(authStore.getSession()!)
    } else if (change === "链接") {
      await authStore.bootstrap("#key=sk-chat&url=" + encodeURIComponent(site.apiBase))
    } else {
      if (change === "其他账号") localStorage.setItem(`new-api-chat:${site.apiBase}:apiKey`, "sk-other")
      if (change === "更换客户端") configureSite({ ...config, oauthClientId: "other" }, location.origin)
      if (change === "更换授权地址") configureSite({ ...config, oauthBase: "https://other.test" }, location.origin)
      await authStore.bootstrap("")
    }
    expect(authStore.getSession()?.profile).toBeUndefined()
    expect(JSON.stringify(sessionStorage)).not.toContain(user.email)
  },
)

test("资料不可用和用户未绑定邮箱均不影响聊天，拒绝令牌状字段", async () => {
  await authorize(new Response(null, { status: 403 }))
  expect(authStore.getSession()?.profile).toBeUndefined()
  await authorize({ sub: "108", name: "小林", preferred_username: "sk-secret", email: "" })
  expect(authStore.getSession()?.profile).toEqual({ sub: "108", name: "小林" })
  expect(JSON.stringify(sessionStorage)).not.toContain("sk-secret")
  await authorize(user, { scope: "tokens:read openid" })
  expect(authStore.getSession()?.profile).toEqual({ sub: "108" })
})

test("授权资料已取得但密钥没有通过验证时，不保留用户资料", async () => {
  request.mockResolvedValueOnce(Response.json({ access_token: "temporary", token_type: "bearer" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-chat" }] }))
    .mockResolvedValueOnce(Response.json(user))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  await completeOAuth(await callback())
  expect(authStore.getSession()).toBeNull()
  expect(getAuthNotice()).toContain("模型列表")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(user.email)
})

test("有用户额度时保留零值，不额外查询；缺失时用 OAuth 的剩余额度，换算与令牌相同", async () => {
  await authorize()
  request.mockResolvedValueOnce(Response.json({ data: { user_quota: { total_available: 0 }, total_available: 500000 } }))
  await expect(apiClient.getBalance()).resolves.toEqual({ account: 0, token: 1 })
  expect(request).toHaveBeenCalledTimes(5)
  request.mockResolvedValueOnce(Response.json({ data: { unlimited_quota: true } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { quota: 1500000, used_quota: 90000 } }))
  await expect(apiClient.getBalance()).resolves.toEqual({ account: 3, token: "unlimited" })
  const [[usage, key], [balance, grant]] = request.mock.calls.slice(-2)
  expect(usage).toBe(site.apiBase + "/api/usage/token/")
  expect(new Headers(key?.headers).get("Authorization")).toBe("Bearer sk-chat")
  expect(balance).toBe(oauthBase + "/api/v1/oauth/balance")
  expect(new Headers(grant?.headers).get("Authorization")).toBe("Bearer temporary-access")
  expect(grant).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" })
  expect(JSON.stringify([localStorage, sessionStorage, authStore.getSession()])).not.toContain("temporary-access")
})

test.each([401, 403])("授权余额接口返回 %i 时保留聊天会话与令牌额度，不反复请求", async status => {
  await authorize()
  request.mockResolvedValueOnce(Response.json({ data: { total_available: 500000 } }))
    .mockResolvedValueOnce(new Response(null, { status }))
    .mockResolvedValueOnce(Response.json({ data: { total_available: 250000 } }))
  await expect(apiClient.getBalance()).resolves.toEqual({ token: 1 })
  expect(authStore.getSession()?.profile).toEqual(user)
  await expect(apiClient.getBalance()).resolves.toEqual({ token: 0.5 })
  expect(request.mock.calls.filter(([url]) => String(url).endsWith("oauth/balance"))).toHaveLength(1)
})

test.each(["无余额权限", "令牌过期", "刷新网页", "更换授权服务"])("%s 时不使用旧 OAuth 授权查询余额", async reason => {
  await authorize(user, reason === "无余额权限" ? { scope: "openid profile email tokens:read" } : {})
  if (reason === "令牌过期") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3601_000)
  if (reason === "刷新网页") await authStore.bootstrap("")
  if (reason === "更换授权服务") configureSite({ ...config, oauthBase: "https://other.test" }, location.origin)
  request.mockResolvedValueOnce(Response.json({ data: { unlimited_quota: true } }))
  await expect(apiClient.getBalance()).resolves.toEqual({ token: "unlimited" })
  expect(request).toHaveBeenCalledTimes(5)
})

test("令牌用量不可用时仍能显示 OAuth 用户余额，密钥 401 时停止授权查询", async () => {
  await authorize()
  request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ data: { quota: 0 } }))
  await expect(apiClient.getBalance()).resolves.toEqual({ account: 0 })
  request.mockResolvedValueOnce(new Response(null, { status: 429 }))
  await expect(apiClient.getBalance()).resolves.toBeNull()
  request.mockResolvedValueOnce(new Response(null, { status: 401 }))
  await expect(apiClient.getBalance()).rejects.toMatchObject({ status: 401 })
  expect(authStore.getSession()).toBeNull()
  expect(request.mock.calls.filter(([url]) => String(url).endsWith("oauth/balance"))).toHaveLength(1)
})

test("用户退出后到达的 OAuth 余额不会显示在新会话", async () => {
  await authorize()
  request.mockResolvedValueOnce(Response.json({ data: { total_available: 500000 } }))
    .mockImplementationOnce(async () => {
      await authStore.signOut()
      return Response.json({ data: { quota: 2000000 } })
    })
  await expect(apiClient.getBalance()).resolves.toEqual({ token: 1 })
  expect(authStore.getSession()).toBeNull()
})
