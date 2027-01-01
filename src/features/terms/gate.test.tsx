import { readFileSync } from "node:fs"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, test } from "vitest"
import AboutSettings from "@/components/layout/about-settings"
import { DataNotice } from "@/components/layout/data-notice"
import { configureSite } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { testConfig } from "@/test/site"
import { en } from "./en"
import { TermsGate } from "./gate"
import { zhCN } from "./zh-CN"

const key = "new-api-chat:terms"
const own = "https://school.example.test/terms"
const signIn = () => act(async () => {
  await authStore.bootstrap(`#key=sk-terms-test&url=${encodeURIComponent(testConfig.apiBase)}`)
})
const open = () => render(<TermsGate><p>对话页面</p></TermsGate>)
const click = (name: string) => userEvent.click(screen.getByRole("button", { name }))

afterEach(async () => {
  await authStore.signOut()
  configureSite(testConfig, location.origin)
})

test("没有登录时不询问，登录后确认一次，以后不再问", async () => {
  const first = open()
  screen.getByText("对话页面")
  await signIn()
  const dialog = await screen.findByRole("alertdialog", { name: "用户协议" })
  expect(screen.queryByText("对话页面")).toBeNull()
  expect(dialog.textContent).toContain("云端不存储")
  await click("同意并继续")
  screen.getByText("对话页面")
  first.unmount()
  open()
  screen.getByText("对话页面")
})

test("选退出登录就删除密钥，不加载对话，下次登录仍会询问", async () => {
  await signIn()
  open()
  await screen.findByRole("alertdialog")
  await click("退出登录")
  await waitFor(() => expect(authStore.getSession()).toBeNull())
  expect(JSON.stringify(localStorage)).not.toContain("sk-terms-test")
  await signIn()
  await screen.findByRole("alertdialog")
})

test("协议版本提高后再问一次，在另一个标签页同意后一起放行", async () => {
  localStorage.setItem(key, "0")
  await signIn()
  open()
  await screen.findByRole("alertdialog")
  localStorage.setItem(key, "1")
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key })) })
  await screen.findByText("对话页面")
})

test("部署方有自己的协议时只给链接，同意过自带协议也要重新确认", async () => {
  configureSite({ ...testConfig, termsUrl: own }, location.origin)
  localStorage.setItem(key, "1")
  await signIn()
  open()
  const dialog = await screen.findByRole("alertdialog")
  expect(screen.getByRole("link", { name: "查看用户协议" }).getAttribute("href")).toBe(own)
  expect(dialog.textContent).not.toContain("云端不存储")
  await click("同意并继续")
  expect(localStorage.getItem(key)).toBe(own)
})

test("中英文协议逐段对应，MIT 协议与仓库里的一致", () => {
  expect(en.sections.map(({ text }) => text.length)).toEqual(zhCN.sections.map(({ text }) => text.length))
  expect(readFileSync("public/license.txt", "utf8")).toBe(readFileSync("LICENSE", "utf8"))
})

test("关于页只有名称、版本和三个链接，自带协议在弹窗里打开", async () => {
  const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href")
  const view = render(<AboutSettings />)
  expect([href("MIT 协议"), href("第三方许可")]).toEqual(["/license.txt", "/third-party-licenses.txt"])
  await click("用户协议")
  expect((await screen.findByRole("dialog", { name: "用户协议" })).textContent).toContain("免责说明")
  view.unmount()
  configureSite({ ...testConfig, termsUrl: own }, location.origin)
  render(<AboutSettings />)
  expect(href("用户协议")).toBe(own)
})

test("保存说明只写本站实际有的做法", () => {
  const view = render(<DataNotice />)
  expect(view.container.textContent).toContain("云端不存储")
  expect(view.container.textContent).toContain("或自行配置同步")
  expect(view.container.textContent).not.toContain("1 小时")
  configureSite({ ...testConfig, backend: true, sync: false }, location.origin)
  view.unmount()
  const { container } = render(<DataNotice />)
  expect(container.textContent).toContain("最长保留 1 小时")
  expect(container.textContent).not.toContain("自行配置同步")
})
