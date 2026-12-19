import { expect, test } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { login, mockChat } from "@/test/chat"
import App from "./App"

test("没有密钥时提供登录入口", async () => {
  await authStore.bootstrap()
  render(<App />)
  expect(screen.getByRole("button", { name: "登录" })).toBeDefined()
})

test("切换模型后请求携带所选模型，流式增量拼成完整回复", async () => {
  const chats = mockChat()
  await login()
  expect(location.hash).toBe("")
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole("combobox"))
  await user.click(await screen.findByRole("option", { name: /deepseek-chat/i }))
  await user.type(await screen.findByRole("textbox"), "介绍一下你自己{Enter}")
  expect(await screen.findByText("你好，世界", {}, { timeout: 8000 })).toBeDefined()
  expect(chats).toHaveLength(1)
  const [chat] = chats
  expect(chat.url).toBe(site.apiBase + "/v1/responses")
  expect(chat.headers.get("Authorization")).toBe("Bearer sk-test")
  expect(chat.body.model).toBe("deepseek-chat")
  expect(chat.body.stream).toBe(true)
  expect(chat.body.input.at(-1)).toEqual({ role: "user", content: "介绍一下你自己" })
})
