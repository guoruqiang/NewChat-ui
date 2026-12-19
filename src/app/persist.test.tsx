import { expect, test } from "vitest"
import { act, render, screen, waitFor, cleanup, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { get, keys } from "idb-keyval"
import { authStore } from "@/features/auth/auth-store"
import { site } from "@/config/site"
import { login, mockChat } from "@/test/chat"
import App from "./App"

test("标题和消息写入本机，重新挂载后可从会话列表恢复", async () => {
  mockChat("这是回答")
  const { accountId } = await login()
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  await user.type(await screen.findByRole("textbox"), "第一条问题{Enter}")
  await screen.findByText("这是回答", {}, { timeout: 8000 })

  const prefix = `new-api-chat:${accountId}:`
  await waitFor(
    async () => {
      const key = (await keys<string>()).find((k) => k.startsWith(prefix + "messages:"))
      expect(key && (await get(key))).toContain("这是回答")
      expect(await get(prefix + "threads")).toContain("第一条问题")
    },
    { timeout: 8000 },
  )

  cleanup()
  await authStore.bootstrap()
  render(<App />)
  await user.click(await screen.findByRole("button", { name: "显示侧栏" }))
  await user.click(await screen.findByText("第一条问题"))
  expect(await screen.findByText("这是回答", {}, { timeout: 8000 })).toBeDefined()
})

test("同一个页面切换账号会重建对话、模型和存储，再次登录可读回原账号的历史", async () => {
  const chats = mockChat()
  const user = userEvent.setup()
  await login("sk-first-user")
  render(<App />)
  await user.click(await screen.findByRole("combobox"))
  await user.click(await screen.findByRole("option", { name: /deepseek-chat/i }))
  const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  const sidebar = () => within(screen.getByRole("navigation", { name: "对话列表" }))
  await user.type(input(), "甲的记录{Enter}")
  await screen.findByText("你好，世界")
  await user.click(screen.getByRole("button", { name: "显示侧栏" }))
  await sidebar().findByText("甲的记录")
  await user.type(input(), "甲的草稿")

  await act(async () => { await login("sk-second-user") })
  await screen.findByRole("combobox", { name: /GPT-6.3 Astra/ })
  await sidebar().findByRole("button", { name: "新对话" })
  expect(sidebar().queryByRole("searchbox")).toBeNull()
  expect(sidebar().queryByRole("button", { name: "更多操作" })).toBeNull()
  expect(screen.queryByText("甲的记录")).toBeNull()
  expect(input().value).toBe("")
  await user.type(input(), "乙的记录{Enter}")
  await screen.findByText("你好，世界")
  expect(chats[1].headers.get("Authorization")).toBe("Bearer sk-second-user")
  expect(chats[1].body.model).toBe(site.defaultModel)
  expect(chats[1].body.input).toEqual([{ role: "user", content: "乙的记录" }])

  await act(async () => { await login("sk-first-user") })
  await screen.findByRole("combobox", { name: /DeepSeek Chat/ })
  await user.click(await sidebar().findByText("甲的记录"))
  await screen.findByText("你好，世界")
  expect(screen.queryByText("乙的记录")).toBeNull()
})
