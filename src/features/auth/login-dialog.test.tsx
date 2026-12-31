import { afterEach, expect, test, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { configureSite } from "@/config/site"
import { testConfig } from "@/test/site"
import { LoginDialog } from "./api-key-dialog"
import * as auth from "./auth-store"

afterEach(() => configureSite(testConfig, location.origin))

function open(config: Record<string, unknown> = {}) {
  configureSite({ ...testConfig, ...config }, location.origin)
  const onClose = vi.fn()
  render(<LoginDialog draft="未发的问题" onClose={onClose} />)
  return { dialog: screen.getByRole("dialog", { name: "登录" }), onClose }
}

test("上方是可改名的 New API 登录，点击后关闭弹窗并带着草稿去登录", async () => {
  const redirect = vi.spyOn(auth.authStore, "redirectToLogin").mockImplementation(() => {})
  const { dialog, onClose } = open({ loginLabel: " 使用校园账号登录 " })
  const buttons = within(dialog).getAllByRole("button")
  expect(buttons[0].textContent).toBe("使用校园账号登录")
  expect(within(dialog).getByText("或", { exact: true })).toBeDefined()
  expect(within(dialog).getByRole("button", { name: "使用 API 密钥登录" })).toBeDefined()
  await userEvent.setup().click(buttons[0])
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(redirect).toHaveBeenCalledWith("未发的问题")
})

test("未配置名称时显示「使用 New API 登录」，开启 OAuth 时同一个按钮走授权", async () => {
  const redirect = vi.spyOn(auth.authStore, "redirectToLogin").mockImplementation(() => {})
  const { dialog } = open({ loginLabel: "", oauthEnabled: true, oauthClientId: "chat" })
  await userEvent.setup().click(within(dialog).getByRole("button", { name: "使用 New API 登录" }))
  expect(redirect).toHaveBeenCalledWith("未发的问题")
})

test("没有可跳转的登录页时始终显示 API 密钥登录，否则无法登录", () => {
  const { dialog } = open({ keyLogin: false, apiBase: "", loginUrl: "", oauthEnabled: false })
  expect(within(dialog).queryByRole("button", { name: "使用 New API 登录" })).toBeNull()
  expect(within(dialog).queryByText("或", { exact: true })).toBeNull()
  expect(within(dialog).getByRole("button", { name: "使用 API 密钥登录" })).toBeDefined()
})

test("默认只有账号登录，站点开启后才显示 API 密钥登录", () => {
  const { dialog } = open({ keyLogin: false })
  expect(within(dialog).getByRole("button", { name: "使用 New API 登录" })).toBeDefined()
  expect(within(dialog).queryByText("或", { exact: true })).toBeNull()
  expect(within(dialog).queryByLabelText("API 密钥")).toBeNull()
  expect(within(dialog).queryByRole("button", { name: "使用 API 密钥登录" })).toBeNull()
})

test("接口地址由站点指定时不显示，也不能在弹窗里修改", () => {
  const { dialog } = open()
  expect(dialog.textContent).not.toContain(testConfig.apiBase)
  expect(within(dialog).queryByRole("textbox", { name: "接口根地址" })).toBeNull()
})

test("密钥为空或只有空格时拒绝提交并提示，不发起验证", async () => {
  const signIn = vi.spyOn(auth, "signInWithApiKey")
  const { dialog, onClose } = open()
  const user = userEvent.setup()
  const field = within(dialog).getByLabelText("API 密钥")
  const submit = within(dialog).getByRole("button", { name: "使用 API 密钥登录" })
  await user.click(submit)
  expect(within(dialog).getByRole("alert").textContent).toBe("请输入 API 密钥。")
  expect(document.activeElement).toBe(field)
  await user.type(field, "   {Enter}")
  expect(within(dialog).getByRole("alert").textContent).toBe("请输入 API 密钥。")
  expect(signIn).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test("开放修改地址时显示地址输入框，地址为空时拒绝提交并提示", async () => {
  const signIn = vi.spyOn(auth, "signInWithApiKey")
  const { dialog } = open({ allowApiBaseEdit: true })
  const user = userEvent.setup()
  const address = within(dialog).getByRole("textbox", { name: "接口根地址" })
  expect((address as HTMLInputElement).value).toBe(testConfig.apiBase)
  // 等弹窗完成初始聚焦，避免在键入密钥时切走焦点。
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  await user.clear(address)
  await user.type(within(dialog).getByLabelText("API 密钥"), "sk-valid")
  await user.click(within(dialog).getByRole("button", { name: "使用 API 密钥登录" }))
  expect(within(dialog).getByRole("alert").textContent).toBe("请填写接口根地址。")
  expect(signIn).not.toHaveBeenCalled()
})
