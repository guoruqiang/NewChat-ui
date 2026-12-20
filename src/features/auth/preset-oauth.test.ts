import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { configureSite } from "@/config/site"
import { testConfig } from "@/test/site"
import { authStore, getAuthNotice, isAuthorizingPreset, signInWithApiKey } from "./auth-store"
import { handlePresetFrame } from "./oauth"

const config = {
  ...testConfig, oauthEnabled: true, oauthOnPreset: true,
  oauthClientId: "public-chat", oauthBase: "https://auth.example.test/new",
}
const link = "#key=sk-preset&url=" + encodeURIComponent(config.apiBase)
const savedKey = `new-api-chat:${config.apiBase}:apiKey`
const request = vi.fn<typeof fetch>()

beforeEach(async () => {
  configureSite(config, location.origin)
  vi.stubGlobal("fetch", request.mockReset())
  await authStore.bootstrap("")
})

afterEach(() => configureSite(testConfig, location.origin))

async function start() {
  history.replaceState(null, "", "/chat?ref=preset" + link)
  const result = authStore.bootstrap()
  expect(isAuthorizingPreset()).toBe(true)
  expect(location.pathname + location.search + location.hash).toBe("/chat?ref=preset")
  const frame = await vi.waitFor(() => {
    const frame = document.querySelector("iframe")
    if (!frame) throw new Error("未发起预设授权")
    return frame
  })
  const url = new URL(frame.src)
  const params = new URLSearchParams({ state: url.searchParams.get("state")!, code: "mock-code" })
  function respond() {
    const getter = vi.spyOn(window, "frameElement", "get").mockReturnValue(frame)
    try {
      expect(handlePresetFrame(params)).toBe(true)
    } finally {
      getter.mockRestore()
    }
  }
  return { frame, url, params, respond, result }
}

test("先静默授权，预设密钥不进入请求和存储，授权成功后保留个人资料和草稿", async () => {
  sessionStorage.setItem(`new-api-chat:${config.apiBase}:draft`, "保留我的问题")
  const { url, frame, respond, result } = await start()
  expect(frame.hidden).toBe(true)
  expect(url.origin + url.pathname).toBe(config.oauthBase + "/oauth2/auth")
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    prompt: "none", client_id: config.oauthClientId, code_challenge_method: "S256",
    redirect_uri: location.origin + "/oauth/callback",
  })
  expect(url.href).not.toMatch(/sk-preset|code_verifier/)
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/sk-preset|verifier|pending/)
  request.mockResolvedValueOnce(Response.json({ token_type: "Bearer", access_token: "temporary" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-oauth" }] }))
    .mockResolvedValueOnce(Response.json({ sub: "108", preferred_username: "小林" }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "example-chat" }] }))
  respond()
  respond()
  const signedIn = await result
  expect(signedIn).toMatchObject({ apiKey: "sk-oauth", profile: { preferred_username: "小林" } })
  expect(authStore.takeDraft()).toBe("保留我的问题")
  expect(localStorage.getItem(savedKey)).toBe("sk-oauth")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/sk-preset|temporary|verifier/)
  expect(frame.isConnected).toBe(false)
  expect(request.mock.calls.map(([target]) => target)).toEqual([
    config.oauthBase + "/oauth2/token", config.oauthBase + "/api/v1/oauth/tokens",
    config.oauthBase + "/oauth2/userinfo", config.apiBase + "/v1/models",
  ])
  for (const [, init] of request.mock.calls) {
    expect(String(init?.body) + new Headers(init?.headers).get("authorization")).not.toContain("sk-preset")
  }
  expect(await authStore.bootstrap("")).toEqual(signedIn)
  expect(document.querySelector("iframe")).toBeNull()
})

test.each(["未登录", "拒绝", "错误状态", "换码失败", "无可用密钥", "验证失败", "网络异常", "加载失败", "超时"])(
  "%s时使用原预设，保留访客草稿，刷新不再尝试", async reason => {
    const timer = new AbortController()
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal)
    sessionStorage.setItem(`new-api-chat:${config.apiBase}:draft`, "草稿")
    const { frame, params, respond, result } = await start()
    if (reason === "未登录") params.set("error", "login_required")
    if (reason === "拒绝") params.set("error", "access_denied")
    if (reason === "错误状态") params.set("state", "wrong")
    if (reason === "网络异常") request.mockRejectedValueOnce(new TypeError("网络异常"))
    if (reason === "换码失败") request.mockResolvedValueOnce(new Response(null, { status: 400 }))
    if (reason === "无可用密钥" || reason === "验证失败") {
      request.mockResolvedValueOnce(Response.json({ token_type: "Bearer", access_token: "temporary" }))
        .mockResolvedValueOnce(Response.json({ data: reason === "无可用密钥" ? [] : [{ token: "sk-failed" }] }))
        .mockResolvedValueOnce(Response.json({ sub: "108", name: "不可保留" }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
    }
    if (reason === "超时") timer.abort()
    else if (reason === "加载失败") frame.dispatchEvent(new Event("error"))
    else respond()
    const signedIn = await result
    expect(signedIn?.apiKey).toBe("sk-preset")
    expect(signedIn?.profile).toBeUndefined()
    expect(getAuthNotice()).toBeNull()
    expect(frame.isConnected).toBe(false)
    expect(localStorage.getItem(savedKey)).toBe("sk-preset")
    expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/temporary|sk-failed|不可保留/)
    expect(authStore.takeDraft()).toBe("草稿")
    respond()
    expect(await authStore.bootstrap("")).toEqual(signedIn)
    expect(document.querySelector("iframe")).toBeNull()
    if (["未登录", "拒绝", "错误状态", "加载失败", "超时"].includes(reason)) expect(request).not.toHaveBeenCalled()
  },
)

test("关闭任一开关和旧格式都直接使用预设，错误地址不触发授权", async () => {
  const append = vi.spyOn(document.body, "append")
  configureSite({ ...config, oauthEnabled: false }, location.origin)
  expect((await authStore.bootstrap(link))?.apiKey).toBe("sk-preset")
  configureSite({ ...config, oauthOnPreset: false }, location.origin)
  expect((await authStore.bootstrap(link))?.apiKey).toBe("sk-preset")
  configureSite(config, location.origin)
  const legacy = encodeURIComponent(JSON.stringify({ key: "sk-legacy", url: config.apiBase }))
  expect((await authStore.bootstrap("#/?settings=" + legacy))?.apiKey).toBe("sk-legacy")
  expect(await authStore.bootstrap("#key=sk-bad&url=https://wrong.test")).toBeNull()
  expect(getAuthNotice()).toContain("地址不匹配")
  expect(localStorage.getItem(savedKey)).toBe("sk-legacy")
  expect(append).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

test.each(["退出", "手动登录", "其他标签页换号", "站点变化"])("%s后不再使用迟到的授权或预设", async action => {
  const { frame, respond, result } = await start()
  if (action === "退出") await authStore.signOut()
  if (action === "手动登录") {
    request.mockResolvedValueOnce(Response.json({ data: [] }))
    await signInWithApiKey("sk-new", new AbortController().signal)
  }
  if (action === "其他标签页换号") localStorage.setItem(savedKey, "sk-new")
  if (action === "站点变化") configureSite({ ...config, apiBase: "/other" }, location.origin)
  respond()
  await result
  expect(frame.isConnected).toBe(false)
  expect(authStore.getSession()?.apiKey).toBe(action === "手动登录" ? "sk-new" : undefined)
  expect(localStorage.getItem(savedKey)).toBe(["手动登录", "其他标签页换号"].includes(action) ? "sk-new" : null)
  expect(JSON.stringify(localStorage)).not.toContain("sk-preset")
  expect(request).toHaveBeenCalledTimes(action === "手动登录" ? 1 : 0)
  expect(isAuthorizingPreset()).toBe(false)
})

test("模型验证中退出后，迟到的成功响应也不能激活 OAuth 或预设账号", async () => {
  const { respond, result } = await start()
  request.mockResolvedValueOnce(Response.json({ token_type: "Bearer", access_token: "temporary", scope: "tokens:read" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-oauth" }] }))
    .mockImplementationOnce(async () => {
      await authStore.signOut()
      return Response.json({ data: [{ id: "example-chat" }] })
    })
  respond()
  expect(await result).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
  expect(localStorage.getItem(savedKey)).toBeNull()
  expect(isAuthorizingPreset()).toBe(false)
})

test("预设静默授权也优先使用只有 GPT 模型的密钥", async () => {
  const { respond, result } = await start()
  request.mockResolvedValueOnce(Response.json({ token_type: "Bearer", access_token: "temporary" }))
    .mockResolvedValueOnce(Response.json({ data: [{ token: "sk-other" }, { token: "sk-only-gpt" }] }))
    .mockResolvedValueOnce(Response.json({ sub: "multi" }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "deepseek-chat" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "gpt-6.3" }] }))
  respond()
  expect((await result)?.apiKey).toBe("sk-only-gpt")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/sk-preset|sk-other|temporary/)
  expect(request).toHaveBeenCalledTimes(5)
})
