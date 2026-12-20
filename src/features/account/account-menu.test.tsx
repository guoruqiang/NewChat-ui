import { StrictMode } from "react"
import { expect, test, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { get, keys, set } from "idb-keyval"
import App from "@/app/App"
import { site } from "@/config/site"
import { apiClient } from "@/lib/api/client"
import { createChatStorage } from "@/lib/storage"
import { getSession } from "@/lib/api/session"
import { login, mockChat } from "@/test/chat"

async function start(key: string) {
  const user = userEvent.setup()
  const session = await login(key)
  mockChat()
  const balance = vi.spyOn(apiClient, "getBalance").mockResolvedValue({ account: 1.23, token: 0 })
  render(<StrictMode><App /></StrictMode>)
  await screen.findByRole("combobox")
  async function menu() {
    await user.click(screen.getByRole("button", { name: "账户菜单" }))
    await screen.findByRole("menu", { name: "账户菜单" })
  }
  async function settings(category: "账户" | "通用" | "数据" = "数据") {
    await menu()
    await user.click(screen.getByRole("menuitem", { name: "设置" }))
    const dialog = await screen.findByRole("dialog", { name: "设置" })
    const general = within(dialog).getByRole("button", { name: "通用" })
    expect(general.getAttribute("aria-current")).toBe("page")
    if (category !== "通用") await user.click(within(dialog).getByRole("button", { name: category }))
    if (category === "数据") await screen.findByRole("button", { name: "清空本机对话记录" })
  }
  async function quota() {
    await menu()
    const entry = screen.getByRole("menuitem", { name: /查看额度/ })
    act(() => { entry.focus() })
    await user.keyboard("{ArrowRight}")
    await screen.findByTitle("刷新余额")
    return within(screen.getByRole("menu", { name: "账户额度" }))
  }
  return { user, balance, menu, quota, settings, session }
}

test("账户菜单只显示已配置的控制台链接，页面中不包含令牌", async () => {
  const { quota, session } = await start("sk-test-menu")
  await quota()
  expect(document.body.innerHTML).not.toContain(session.apiKey)
  const links = screen.getByRole("menu", { name: "账户额度" }).querySelectorAll("a[href]")
  expect(Array.from(links, (link) => link.getAttribute("href"))).toEqual([site.consoleUrl])
})

test("严格模式只在加载时查一次余额，手动刷新遇到 429 静默保留原值", async () => {
  const { user, quota, balance, settings } = await start("sk-quota")
  expect(balance).toHaveBeenCalledOnce()
  const initial = await quota()
  expect(initial.getByRole("menuitem", { name: /账户余额.*1\.23/ })).toBeDefined()
  expect(initial.queryByText(/令牌|密钥额度|0\.00/)).toBeNull()
  await user.keyboard("{Escape}{Escape}")
  await settings("账户")
  const token = () => within(screen.getByRole("group", { name: "令牌额度" }))
  expect(token().getByText(/0\.00/)).toBeDefined()
  expect(screen.getByRole("group", { name: "账户余额" }).textContent).toContain("1.23")
  await user.click(screen.getByRole("button", { name: "关闭" }))
  const reopened = await quota()
  expect(balance).toHaveBeenCalledOnce()
  balance.mockRestore()
  const request = vi.fn(async () => new Response(null, { status: 429 }))
  vi.stubGlobal("fetch", request)
  const refresh = reopened.getByTitle("刷新余额")
  act(() => { refresh.focus() })
  await user.keyboard("{Enter}")
  expect(request).toHaveBeenCalledOnce()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(reopened.getByRole("menuitem", { name: /账户余额.*1\.23/ })).toBeDefined()
  request.mockResolvedValueOnce(Response.json({ data: { total_available: 125000 } }))
  await user.keyboard("{Enter}")
  expect(await reopened.findByRole("menuitem", { name: /授权登录后可查看余额/ })).toBeDefined()
  expect(screen.queryByText(/账户余额/)).toBeNull()
  await user.keyboard("{Escape}{Escape}")
  await settings("账户")
  expect(token().getByText(/0\.25/)).toBeDefined()
  expect(request).toHaveBeenCalledTimes(2)
})

test("账户设置默认收起密钥表单，点击才展开，空密钥拒绝提交，取消后收起", async () => {
  const { user, settings } = await start("sk-collapsed")
  await settings("账户")
  const dialog = within(screen.getByRole("dialog", { name: "设置" }))
  expect(dialog.queryByLabelText("新 API 密钥")).toBeNull()
  await user.click(dialog.getByRole("button", { name: "更换 API 密钥" }))
  const field = dialog.getByLabelText("新 API 密钥")
  expect(document.activeElement).toBe(field)
  await user.click(dialog.getByRole("button", { name: "验证并更换" }))
  expect(dialog.getByRole("alert").textContent).toBe("请输入 API 密钥。")
  expect(getSession()?.apiKey).toBe("sk-collapsed")
  await user.click(dialog.getByRole("button", { name: "取消" }))
  expect(dialog.queryByLabelText("新 API 密钥")).toBeNull()
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "更换 API 密钥" }))
})

test("账户菜单没有独立主题和订阅入口，设置可切换并记住主题，空会话禁用导出", async () => {
  const { user, menu, settings } = await start("sk-theme")
  await menu()
  expect(screen.queryByRole("menuitem", { name: /主题|升级|订阅/ })).toBeNull()
  await user.keyboard("{Escape}")
  await settings()
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "导出当前对话为 Markdown" }).disabled).toBe(true)
  await user.click(screen.getByRole("button", { name: "通用" }))
  await user.click(screen.getByRole("button", { name: /主题/ }))
  const dark = await screen.findByRole("menuitemradio", { name: "深色" })
  act(() => { dark.focus() })
  await user.keyboard("{Enter}")
  expect(localStorage.getItem("new-api-chat:theme")).toBe("dark")
  expect(document.documentElement.classList.contains("dark")).toBe(true)
  await user.click(screen.getByRole("button", { name: "关闭" }))
  localStorage.setItem("new-api-chat:theme", "light")
  act(() => { window.dispatchEvent(new Event("new-api-chat:theme-change")) })
  await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false))
})

test("清空需确认，取消无影响，确认后仅清当前账号并可继续对话", async () => {
  const key = "sk-clear"
  const previous = await login(key)
  const storage = createChatStorage(previous.accountId)
  await storage.initialize("regular")
  await storage.initialize("older")
  await storage.archive("older")
  const { user, settings, session } = await start(key)
  const prefix = "new-api-chat:" + session.accountId + ":"
  await set("new-api-chat:other:threads", "保留")
  await user.type(await screen.findByRole("textbox"), "清理测试{Enter}")
  await screen.findByText("你好，世界")
  await waitFor(async () => expect(await get(prefix + "threads")).toContain("清理测试"))
  await settings()
  await user.click(screen.getByText("清空本机对话记录"))
  await user.click(await screen.findByText("取消"))
  expect(await get(prefix + "threads")).toContain("清理测试")
  await settings()
  await user.click(screen.getByText("清空本机对话记录"))
  await user.click(await screen.findByText("确认清空"))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(screen.queryByText("你好，世界")).toBeNull()
  expect(screen.queryByText("清理测试")).toBeNull()
  expect((await storage.list()).threads).toHaveLength(0)
  expect((await keys<string>()).filter((key) => key.startsWith(prefix))).toEqual([])
  expect(await get("new-api-chat:other:threads")).toBe("保留")
  expect(getSession()).toBe(session)
  await user.type(screen.getByRole("textbox"), "继续提问{Enter}")
  expect(await screen.findByText("你好，世界")).toBeDefined()
})

test.each([true, false])("退出时按用户选择处理本机记录，清除选项为 %s", async (remove) => {
  const { user, menu, session } = await start("sk-signout-" + remove)
  const key = "new-api-chat:" + session.accountId + ":messages:old"
  await set(key, "以前的记录")
  await menu()
  await user.click(screen.getByText("退出登录"))
  const toggle = await screen.findByRole("switch", { name: "同时清空本机对话记录" })
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  if (remove) await user.click(toggle)
  await user.click(screen.getByText(remove ? "清空并退出" : "确认退出"))
  await waitFor(() => expect(getSession()).toBeNull())
  expect(await get(key)).toBe(remove ? undefined : "以前的记录")
})

test("生成期间不允许清空记录，回答完成后恢复可用", async () => {
  const { user, settings } = await start("sk-busy")
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(async function* () {
    yield { text: "正在回答" }
    await pending
  })
  await user.type(await screen.findByRole("textbox"), "保持写入{Enter}")
  await screen.findByText("正在回答")
  await settings()
  await user.click(screen.getByText("清空本机对话记录"))
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "确认清空" })
  expect(button.disabled).toBe(true)
  expect(screen.getByText(/等会话加载或生成结束/)).toBeDefined()
  await act(async () => { finish() })
  await waitFor(() => expect(button.disabled).toBe(false))
  await user.click(screen.getByText("取消"))
  expect(screen.getByText("正在回答")).toBeDefined()
})
