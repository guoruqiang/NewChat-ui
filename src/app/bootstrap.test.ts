import { expect, test } from "vitest"
import { site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"

test("旧版登录链接读出密钥并从地址栏移除", async () => {
  const settings = JSON.stringify({ key: "sk-demo", url: encodeURIComponent(site.apiBase) })
  history.replaceState(null, "", `/#/?settings=${settings}`)
  const session = await authStore.bootstrap()
  expect(session?.apiKey).toBe("sk-demo")
  expect(session?.accountId).toMatch(/^[0-9a-f]{16}$/)
  expect(location.hash).toBe("")
  expect(await authStore.bootstrap()).toEqual(session)
  await authStore.signOut()
  expect(await authStore.bootstrap()).toBeNull()
})

test("地址不符时不保存密钥", async () => {
  history.replaceState(null, "", "/#key=sk-demo&url=https%3A%2F%2Fexample.invalid")
  expect(await authStore.bootstrap()).toBeNull()
  expect(location.hash).toBe("")
  expect(await authStore.bootstrap()).toBeNull()
})
