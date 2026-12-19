import { AssistantRuntimeProvider, useLocalRuntime, useAuiState } from "@assistant-ui/react"
import { act, render, screen, waitFor } from "@testing-library/react"
import { get, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { configureSite, site } from "@/config/site"
import { testConfig } from "@/test/site"
import { login } from "@/test/chat"
import { apiClient } from "@/lib/api/client"
import { authStore, expireSession, getAuthNotice, signInWithApiKey } from "./auth-store"
import { AuthNotice } from "./auth-notice"
import { RestoreDraft } from "./restore-draft"

test("接口和令牌共同决定账号指纹，移除凭据时保留页面路径和查询参数", async () => {
  history.replaceState({ page: 2 }, "", "/chat/?ref=test#key=sk-test&url=" + encodeURIComponent(site.apiBase))
  const session = await authStore.bootstrap()
  expect(session?.accountId).toMatch(/^[0-9a-f]{16}$/)
  expect(location.pathname + location.search + location.hash).toBe("/chat/?ref=test")
  expect(history.state).toEqual({ page: 2 })
  expect(await authStore.bootstrap()).toEqual(session)
})

test("无效链接会提示重新登录，不会覆盖之前保存的密钥", async () => {
  const previous = await login()
  history.replaceState(null, "", "/#key=sk-fake&url=https://example.org")
  expect(await authStore.bootstrap()).toBeNull()
  expect(location.hash).toBe("")
  render(<AuthNotice />)
  expect(screen.getByRole("alert").textContent).toContain("接口地址不匹配")
  await act(async () => { expect(await authStore.bootstrap()).toEqual(previous) })
  expect(screen.queryByRole("alert")).toBeNull()
})

test("本机存储失败也会清理地址栏", async () => {
  history.replaceState(null, "", "/#key=sk-demo&url=" + encodeURIComponent(site.apiBase))
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("存储不可用") })
  await expect(authStore.bootstrap()).rejects.toThrow("存储不可用")
  expect(location.hash).toBe("")
})

test("旧会话的 401 不清除新账号，同一会话重复失效只通知一次", async () => {
  const first = await login()
  const second = await login("sk-other")
  const listener = vi.fn()
  const unsubscribe = authStore.subscribe(listener)
  expireSession(first)
  expect(authStore.getSession()).toBe(second)
  expect(listener).not.toHaveBeenCalled()
  expireSession(second)
  expireSession(second)
  expect(listener).toHaveBeenCalledOnce()
  expect(authStore.getSession()).toBeNull()
  expect(getAuthNotice()).toContain("重新登录")
  unsubscribe()
  expect(await authStore.bootstrap()).toBeNull()
  expect(listener).toHaveBeenCalledOnce()
})

test("前一次登录计算得更慢时，仍以最后打开的登录链接为准", async () => {
  let finish!: (digest: ArrayBuffer) => void
  vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  history.replaceState(null, "", "/#key=sk-earlier&url=" + encodeURIComponent(site.apiBase))
  const earlier = authStore.bootstrap()
  expect(location.hash).toBe("")
  const latest = await login("sk-later")
  finish(new ArrayBuffer(32))
  await earlier
  expect(authStore.getSession()).toBe(latest)
  expect(localStorage.getItem(`new-api-chat:${site.apiBase}:apiKey`)).toBe(latest.apiKey)
})

function DraftText() {
  const text = useAuiState((s) => s.composer.text)
  return <output>{text}</output>
}

function DraftHarness() {
  const runtime = useLocalRuntime({ async run() { throw new Error("不应自动发送") } })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RestoreDraft />
      <DraftText />
    </AssistantRuntimeProvider>
  )
}

test("跳转前保存问题，登录后只恢复一次且不自动发送", async () => {
  await authStore.bootstrap()
  const assign = vi.fn()
  vi.stubGlobal("location", { assign })
  try {
    authStore.redirectToLogin("  问题\n下一行")
    expect(assign).toHaveBeenCalledWith(site.loginUrl)
    expect(authStore.takeDraft()).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
  await login()
  render(<DraftHarness />)
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("  问题\n下一行"))
  expect(authStore.takeDraft()).toBeNull()
})

test("普通退出保留记录，选择清除后只删除本账号记录", async () => {
  const { accountId } = await login()
  const key = "new-api-chat:" + accountId + ":threads"
  await set(key, "本账号")
  await set("new-api-chat:other:threads", "其他账号")
  await authStore.signOut()
  expect(await get(key)).toBe("本账号")
  await login()
  await authStore.signOut({ clearLocalData: true })
  expect(await get(key)).toBeUndefined()
  expect(await get("new-api-chat:other:threads")).toBe("其他账号")
  expect(await authStore.bootstrap()).toBeNull()
})

test("同一令牌在不同的 API 根地址使用独立的会话和记录", async () => {
  const previous = await login("sk-same")
  try {
    configureSite({ apiBase: "/another" }, location.origin)
    expect(await authStore.bootstrap()).toBeNull()
    const next = await login("sk-same")
    expect(next.accountId).not.toBe(previous.accountId)
    await authStore.signOut()
  } finally {
    configureSite(testConfig, location.origin)
  }
  expect(await authStore.bootstrap()).toEqual(previous)
})

test("手填密钥只通过授权头验证，复用模型列表并在刷新后恢复", async () => {
  await authStore.bootstrap("")
  const fetch = vi.fn<typeof window.fetch>().mockResolvedValue(Response.json({ data: [{ id: "example-chat" }] }))
  vi.stubGlobal("fetch", fetch)
  const { signal } = new AbortController()
  const url = location.href
  await signInWithApiKey("  sk-manual  ", signal, "保留访客问题")
  const saved = authStore.getSession()
  expect(saved?.apiKey).toBe("sk-manual")
  expect(location.href).toBe(url)
  expect(document.cookie).not.toContain("sk-manual")
  expect(await apiClient.listModels()).toMatchObject([{ id: "example-chat" }])
  expect(fetch).toHaveBeenCalledOnce()
  const [target, init] = fetch.mock.calls[0]
  expect(target).toBe(site.apiBase + "/v1/models")
  expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store", signal })
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-manual")
  expect(await authStore.bootstrap("")).toEqual(saved)
  expect(authStore.takeDraft()).toBe("保留访客问题")
  expect(authStore.takeDraft()).toBeNull()
})

test("密钥格式不对时不请求，验证收到 401 后仍能使用原账号", async () => {
  const original = await login()
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
  vi.stubGlobal("fetch", fetch)
  const { signal } = new AbortController()
  await expect(signInWithApiKey("sk-不合法", signal)).rejects.toThrow("密钥格式")
  expect(fetch).not.toHaveBeenCalled()
  await expect(signInWithApiKey("sk-rejected", signal)).rejects.toMatchObject({ status: 401 })
  expect(authStore.getSession()).toBe(original)
  expect(getAuthNotice()).toBeNull()
  expect(await authStore.bootstrap("")).toEqual(original)
})

test.each(["取消", "其他登录"])("%s后，迟到的验证结果不能替换当前密钥", async (action) => {
  const original = await login()
  const controller = new AbortController()
  vi.stubGlobal("fetch", async () => {
    if (action === "取消") controller.abort()
    else await login("sk-latest")
    return Response.json({ data: [] })
  })
  await expect(signInWithApiKey("sk-late", controller.signal)).rejects.toThrow()
  const expected = action === "取消" ? original.apiKey : "sk-latest"
  expect(authStore.getSession()?.apiKey).toBe(expected)
  expect((await authStore.bootstrap(""))?.apiKey).toBe(expected)
})

test("关闭自定义接口时拒绝修改和恢复，换地址验证失败保留原会话，登录链接始终走部署接口", async () => {
  const before = await login()
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal("fetch", request)
  const signal = new AbortController().signal
  const other = "https://other.example.test/new"
  const change = (address: string) => signInWithApiKey("sk-new", signal, undefined, address)
  await expect(change(other)).rejects.toThrow("本站未开放")
  try {
    configureSite({ ...testConfig, allowApiBaseEdit: true }, location.origin)
    for (const value of [other + "/v1/", other + "?token=x", "https://user@other.test", "http://other.test", "//other.test"]) {
      await expect(change(value)).rejects.toThrow()
    }
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(change(other)).rejects.toMatchObject({ status: 403 })
    expect(authStore.getSession()).toBe(before)
    expect(await authStore.bootstrap()).toEqual(before)
    request.mockResolvedValueOnce(Response.json({ data: [{ id: "custom" }] }))
    await change(other + "/")
    const updated = await authStore.bootstrap()
    expect(updated).toMatchObject({ apiBase: other, apiKey: "sk-new" })
    expect(updated?.accountId).not.toBe(before.accountId)
    for (const [url, init] of request.mock.calls) {
      expect(url).toBe(other + "/v1/models")
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-new")
    }
    configureSite(testConfig, location.origin)
    expect(await authStore.bootstrap()).toBeNull()
    configureSite({ ...testConfig, allowApiBaseEdit: true }, location.origin)
    expect(await authStore.bootstrap("#key=sk-forged&url=" + encodeURIComponent(other))).toBeNull()
    const restored = await login()
    expect(restored).toEqual(before)
    expect(await authStore.bootstrap()).toEqual(before)
  } finally {
    configureSite(testConfig, location.origin)
  }
})
