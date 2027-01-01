import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { clear, get, set } from "idb-keyval"
import { configureSite, site } from "@/config/site"
import { apiClient } from "@/lib/api/client"
import { modelCatalog } from "@/lib/model-catalog"
import { chatStore, clearChatStorage, prefixFor } from "@/lib/storage"
import { testConfig } from "@/test/site"
import { authStore, completeOAuth, expireSession, getAuthNotice, signInWithApiKey, switchOAuthKey } from "./auth-store"
import { authorizationUrl } from "./oauth"
import { fingerprint, oauthKeyOptions, rememberOAuthKeys } from "./oauth-keys"
import { loadKeySummaries } from "./oauth-probe"

const oauthBase = "https://auth.example.test/new"
const config = { ...testConfig, oauthBase, oauthEnabled: true, oauthClientId: "picker" }
const signal = new AbortController().signal
const other = "sk-other-sample"
const mixed = "sk-mixed-sample"
const pure = "sk-gpt-sample"
const disabled = "sk-disabled-sample"
const empty = "sk-empty-sample"
const models = new Map<string, string[]>()
const checked: string[] = []
let tokens: string[]
let profile: { sub: string } | null

beforeEach(async () => {
  await clear(chatStore)
  configureSite(config, location.origin)
  await authStore.bootstrap("")
  profile = { sub: "one" }
  tokens = [other, mixed, pure]
  models.clear()
  models.set(other, ["deepseek-chat"])
  models.set(mixed, ["gpt-6.3", "deepseek-chat"])
  models.set(pure, ["vendor/GPT-6.2", "gpt-6.3-astra", "gpt-image-1", "text-embedding-3"])
  models.set(empty, ["gpt-image-1"])
  checked.length = 0
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const key = new Headers(init?.headers).get("authorization")?.slice(7)
    if (url === oauthBase + "/oauth2/token") return Response.json({
      access_token: "temporary-test-access", token_type: "Bearer", expires_in: 300,
    })
    if (url === oauthBase + "/api/v1/oauth/tokens") return Response.json({ data: tokens.map(token => ({ token })) })
    if (url === oauthBase + "/oauth2/userinfo") return Response.json(profile)
    if (url === oauthBase + "/api/v1/oauth/balance" && key === "temporary-test-access") {
      return Response.json({ data: { quota: 500000 } })
    }
    if (url === site.apiBase + "/api/usage/token/") return Response.json({ data: { unlimited_quota: true } })
    if (url === site.apiBase + "/v1/models" && key) {
      checked.push(key)
      const ids = models.get(key)
      if (!ids) return Response.json({ error: { message: "不可用 " + key } }, { status: 401 })
      return Response.json({ data: ids.map(id => ({ id })) })
    }
    throw new Error("未模拟的请求")
  })
})

afterEach(() => configureSite(testConfig, location.origin))

async function login() {
  const url = new URL(await authorizationUrl())
  await completeOAuth(new URLSearchParams({ state: url.searchParams.get("state")!, code: "test-code" }))
  return authStore.getSession()!
}

test("优先纯 GPT，过滤非对话模型和重复密钥，登录后展开列表才补查剩余项", async () => {
  tokens = ["invalid", other, other, mixed, pure, disabled, empty]
  const session = await login()
  expect(session.apiKey).toBe(pure)
  expect(checked).toEqual([other, mixed, pure])
  expect((await apiClient.listModels()).map(model => model.id)).toEqual(models.get(pure)!.slice(0, 2))
  expect(checked).toHaveLength(3)
  await loadKeySummaries(session, signal, () => {})
  expect(checked).toEqual([other, mixed, pure, disabled, empty])
  const options = oauthKeyOptions(session)!
  expect(options.selected).toBe(2)
  expect(options.items.map(item => item.summary)).toEqual([
    "其他系列 · 1 个模型", "含 GPT · 2 个模型", "仅 GPT · 2 个模型", "验证未通过", "验证未通过",
  ])
  expect(JSON.stringify(options)).not.toContain("sk-")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("temporary-test-access")
})

test("无纯 GPT 时选择混合，再回退其他模型，全部不可用时保留脱敏错误", async () => {
  tokens = [disabled, empty, other, mixed]
  expect((await login()).apiKey).toBe(mixed)
  tokens = [empty, other, disabled]
  expect((await login()).apiKey).toBe(other)
  await authStore.signOut()
  tokens = [disabled, empty]
  expect(await login()).toBeNull()
  expect(getAuthNotice()).toContain("HTTP 401 不可用 [已隐藏]")
  expect(JSON.stringify(localStorage)).not.toContain("sk-")
})

test("切换重新校验，缓存和手动添加的模型按密钥分开，保留本次授权的余额权限", async () => {
  const first = await login()
  const old = modelCatalog(first)
  old.start()
  old.save(old.snapshot().models.map(item => ({ ...item, manual: true })))
  models.set(other, ["deepseek-updated"])
  await switchOAuthKey(first, 0, signal)
  const next = authStore.getSession()!
  expect(next).toMatchObject({ apiKey: other, accountId: first.accountId, profile })
  expect(next.keyId).not.toBe(first.keyId)
  const catalog = modelCatalog(next)
  catalog.start()
  expect(catalog.snapshot().models.map(model => model.id)).toEqual(["deepseek-updated"])
  expect(checked).toEqual([other, mixed, pure, other])
  expect(await apiClient.getBalance()).toMatchObject({ account: 1, token: "unlimited" })
  expireSession(first)
  expect(authStore.getSession()).toBe(next)
  await authStore.signOut()
  expect(JSON.stringify(localStorage)).not.toContain("sk-")
  checked.length = 0
  tokens.reverse()
  expect((await login()).apiKey).toBe(other)
  expect(checked).toEqual([other])
  models.delete(other)
  expect((await login()).apiKey).toBe(pure)
})

test("切换失败、空列表或取消后保留原登录和偏好", async () => {
  tokens = [disabled, empty, pure]
  const current = await login()
  const saved = JSON.stringify(localStorage)
  await expect(switchOAuthKey(current, 0, signal)).rejects.toMatchObject({ status: 401 })
  await expect(switchOAuthKey(current, 1, signal)).rejects.toThrow("没有可用的对话模型")
  models.set(empty, ["deepseek"])
  await expect(switchOAuthKey(current, 1, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" })
  expect(authStore.getSession()).toBe(current)
  expect(JSON.stringify(localStorage)).toBe(saved)
})

test("默认保存全部密钥，刷新后可切换。关闭后只留当前密钥，重新登录仍关闭，退出时全部清除", async () => {
  const first = await login()
  const restored = (await authStore.bootstrap(""))!
  expect(restored.accountId).toBe(first.accountId)
  expect(oauthKeyOptions(restored)).toMatchObject({ remember: true, missing: false, items: { length: 3 } })
  await switchOAuthKey(restored, 0, signal)
  const next = authStore.getSession()!
  rememberOAuthKeys(next, false)
  expect(JSON.stringify(localStorage)).not.toMatch(/sk-gpt|sk-mixed/)
  rememberOAuthKeys(next, true)
  expect(JSON.stringify(localStorage)).toMatch(/sk-mixed/)
  rememberOAuthKeys(next, false)
  await authStore.signOut()
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/sk-|temporary-test-access/)
  const again = await login()
  expect(oauthKeyOptions(again)?.remember).toBe(false)
  expect(JSON.stringify(localStorage)).not.toContain(mixed)
  // 刷新后其他密钥已经不在本机，打开开关只对下次登录生效。
  const reloaded = (await authStore.bootstrap(""))!
  expect(oauthKeyOptions(reloaded)).toMatchObject({ remember: false, missing: true, items: { length: 1 } })
  rememberOAuthKeys(reloaded, true)
  expect(oauthKeyOptions(reloaded)).toMatchObject({ remember: true, missing: true })
  expect(oauthKeyOptions(await login())).toMatchObject({ remember: true, missing: false })
  expect(oauthKeyOptions((await authStore.bootstrap(""))!)?.items).toHaveLength(3)
})

test.each(["过期", "手填", "更换客户端", "其他标签页换号"])("%s不沿用之前的多密钥列表", async change => {
  const current = await login()
  if (change === "过期") expireSession(current)
  if (change === "手填") await signInWithApiKey(pure, signal)
  if (change === "更换客户端") configureSite({ ...config, oauthClientId: "different" }, location.origin)
  if (change === "其他标签页换号") localStorage.setItem(`new-api-chat:${site.apiBase}:apiKey`, other)
  const restored = await authStore.bootstrap("")
  expect(restored?.accountId).not.toBe(current.accountId)
  expect(restored?.profile).toBeUndefined()
  if (restored) expect(oauthKeyOptions(restored)).toBeUndefined()
  if (change === "过期" || change === "手填") expect(JSON.stringify(localStorage)).not.toContain(mixed)
})

test("旧会话、项目、附件和扫描件迁入同一账号一次，清空后不恢复，手动登录保留原件", async () => {
  const old = prefixFor(await fingerprint(site.apiBase, other))
  const second = prefixFor(await fingerprint(site.apiBase, pure))
  const threads = [{ remoteId: "t1", status: "regular", title: "原对话" }]
  await set(old + "threads", JSON.stringify(threads), chatStore)
  await set(second + "threads", JSON.stringify([{ ...threads[0], remoteId: "t2" }]), chatStore)
  await set(old + "projects", [{ id: "p1" }], chatStore)
  await set(old + "files", [{ id: "f1", threads: ["t1"] }], chatStore)
  await set(old + "file:f1", new Uint8Array([1, 2]), chatStore)
  await set(old + "scans:t1", new Map([["scan", [3, 4]]]), chatStore)
  await set(old + "messages:t1", "原消息和分支", chatStore)
  const current = await login()
  const target = prefixFor(current.accountId)
  await login()
  expect(JSON.parse(await get(target + "threads", chatStore) ?? "[]")).toHaveLength(2)
  for (const key of ["messages:t1", "projects", "files", "file:f1", "scans:t1"]) {
    expect(await get(target + key, chatStore)).toEqual(await get(old + key, chatStore))
  }
  profile = { sub: "another" }
  const otherUser = await login()
  expect(otherUser.accountId).not.toBe(current.accountId)
  expect(await get(prefixFor(otherUser.accountId) + "threads", chatStore)).toBeUndefined()
  profile = { sub: "one" }
  await clearChatStorage(current.accountId)
  await login()
  expect(await get(target + "threads", chatStore)).toBeUndefined()
  await signInWithApiKey(other, signal)
  expect(prefixFor(authStore.getSession()!.accountId)).toBe(old)
  expect(JSON.parse(await get(old + "threads", chatStore) ?? "[]")).toEqual(threads)
})

test("没有可信用户 ID 时，按密钥隔离记录", async () => {
  profile = null
  const first = await login()
  expect(oauthKeyOptions(first)?.shared).toBe(false)
  await switchOAuthKey(first, 0, signal)
  expect(authStore.getSession()?.accountId).not.toBe(first.accountId)
})

test("旧记录损坏时整个迁移回滚，修复后可重新登录", async () => {
  const old = prefixFor(await fingerprint(site.apiBase, other))
  const bad = prefixFor(await fingerprint(site.apiBase, mixed))
  await set(old + "messages:t", "需保留", chatStore)
  await set(bad + "threads", "损坏的索引", chatStore)
  expect(await login()).toBeNull()
  expect(getAuthNotice()).toContain("原记录已保留")
  expect(await get(old + "messages:t", chatStore)).toBe("需保留")
  await set(bad + "threads", "[]", chatStore)
  expect(await get(prefixFor((await login()).accountId) + "messages:t", chatStore)).toBe("需保留")
})

test("切换期间其他标签页撤销持久保存，迟到的响应不能重新保存密钥", async () => {
  const current = await login()
  let finish: ((value: Response) => void) | undefined
  vi.stubGlobal("fetch", () => new Promise<Response>(resolve => { finish = resolve }))
  const pending = switchOAuthKey(current, 0, signal)
  await vi.waitFor(() => expect(finish).toBeDefined())
  const name = `new-api-chat:${site.apiBase}:oauthKeys`
  const saved = JSON.parse(localStorage.getItem(name)!)
  delete saved.keys
  localStorage.setItem(name, JSON.stringify(saved))
  finish!(Response.json({ data: [{ id: "deepseek-chat" }] }))
  await expect(pending).rejects.toThrow("登录状态已变更")
  expect(authStore.getSession()).toBe(current)
  expect(JSON.stringify(localStorage)).not.toContain(mixed)
})

test("切换时活动密钥写入失败，授权列表和偏好同时回滚", async () => {
  const current = await login()
  const before = JSON.stringify(localStorage)
  const write = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key.endsWith(":apiKey")) throw new Error("本机空间不足")
    write.call(this, key, value)
  })
  await expect(switchOAuthKey(current, 0, signal)).rejects.toThrow("空间不足")
  expect(authStore.getSession()).toBe(current)
  expect(JSON.stringify(localStorage)).toBe(before)
})
