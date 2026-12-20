import { expect, test, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import App from "@/app/App"
import { authStore } from "@/features/auth/auth-store"
import { login, mockChat } from "@/test/chat"

test("欢迎页只保留标题和输入框，访客回车或点击发送先打开登录弹窗，再携带草稿去登录", async () => {
  await authStore.bootstrap()
  const redirect = vi.spyOn(authStore, "redirectToLogin").mockImplementation(() => {})
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const user = userEvent.setup()
  render(<App />)
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  expect(screen.getByRole("heading", { name: "我们从哪里开始？" })).toBeDefined()
  expect(box.placeholder).toBe("输入问题")
  expect(box.rows).toBe(1)
  expect(screen.queryByRole("banner")).toBeNull()
  expect(screen.queryByRole("button", { name: "账户菜单" })).toBeNull()
  for (const title of ["润色英文", "解释概念", "分析数据"]) {
    expect(screen.queryByRole("button", { name: title })).toBeNull()
  }
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "发送" })
  expect(send.disabled).toBe(true)
  await user.type(box, "  ")
  expect(send.disabled).toBe(true)
  await user.clear(box)
  await user.type(box, "请说明复利的含义")
  await user.click(send)
  const dialog = await screen.findByRole("dialog", { name: "登录" })
  expect(redirect).not.toHaveBeenCalled()
  await user.click(within(dialog).getByRole("button", { name: "使用 New API 登录" }))
  expect(redirect).toHaveBeenCalledWith("请说明复利的含义")
  expect(screen.queryByRole("dialog")).toBeNull()
  await user.clear(box)
  await user.type(box, "我的问题")
  fireEvent.keyDown(box, { key: "Enter", isComposing: true, keyCode: 229 })
  expect(screen.queryByRole("dialog")).toBeNull()
  await user.keyboard("{Enter}")
  await user.click(within(await screen.findByRole("dialog", { name: "登录" })).getByRole("button", { name: "使用 New API 登录" }))
  expect(redirect).toHaveBeenLastCalledWith("我的问题")
  expect(redirect).toHaveBeenCalledTimes(2)
  expect(fetch).not.toHaveBeenCalled()
})

test("登录回来恢复一次草稿，不自动提交", async () => {
  const chats = mockChat()
  await login()
  const take = vi.spyOn(authStore, "takeDraft").mockReturnValueOnce("恢复草稿")
  render(<App />)
  const value = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" }).value
  await waitFor(() => expect(value()).toBe("恢复草稿"))
  expect(take).toHaveBeenCalledTimes(1)
  expect(chats).toHaveLength(0)
  cleanup()
  render(<App />)
  await screen.findByRole("combobox")
  expect(value()).toBe("")
})
