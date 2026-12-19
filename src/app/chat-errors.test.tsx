import { expect, test, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { site } from "@/config/site"
import { authStore, expireSession } from "@/features/auth/auth-store"
import { apiClient } from "@/lib/api/client"
import { ApiError, type ApiErrorKind } from "@/lib/types"
import { login, mockChat } from "@/test/chat"
import App from "./App"

const cases: [ApiErrorKind, string, string][] = [
  ["auth", "登录已失效，请重新登录。", "重新登录"],
  ["quota", "余额不足，请充值后再试。", "去充值"],
  ["model", "当前模型不可用，请切换模型后再试。", "切换模型"],
  ["rate", "请求太频繁，请稍后再试。", "重试"],
  ["network", "网络连接中断，请检查网络后重试。", "重试"],
  ["context", "上下文", "只保留最近几轮后重新发送"],
  ["server", "上游服务暂时不可用", "重试"],
]

test.each(cases)("%s 错误说明原因、显示操作并保留问题", async (kind, message, action) => {
  const user = userEvent.setup()
  const chats = mockChat()
  await login("sk-test-" + kind)
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(async function* () {
    yield { text: "部分结果" }
    throw new ApiError(kind, "上游服务暂时不可用")
  })
  render(<App />)
  await screen.findByRole("combobox")
  await user.type(screen.getByRole("textbox", { name: "输入问题" }), "请总结论文{Enter}")
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain(message)
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" }).value).toBe("请总结论文"),
  )
  if (kind !== "auth") expect(screen.getByText("部分结果")).toBeDefined()
  if (kind === "quota") {
    expect(screen.getByRole("link", { name: action }).getAttribute("href")).toBe(site.consoleUrl)
  } else if (kind === "auth") {
    expect(authStore.getSession()).toBeNull()
    const redirect = vi.spyOn(authStore, "redirectToLogin").mockImplementation(() => {})
    await user.click(screen.getByRole("button", { name: action }))
    expect(redirect).toHaveBeenCalledWith("请总结论文")
  } else if (kind === "model") {
    await user.click(screen.getByRole("button", { name: action }))
    await screen.findByRole("option", { name: /deepseek-chat/i })
  } else {
    await user.click(screen.getByRole("button", { name: action }))
    await screen.findByText("你好，世界")
    expect(chats).toHaveLength(1)
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" }).value).toBe("")
  }
})

test.each([
  [401, "", "登录已失效"], [403, "", "切换模型"], [403, "insufficient_user_quota", "余额不足"],
  [404, "", "设置 → 模型"], [405, "", "设置 → 模型"], [413, "", "上下文"], [429, "", "请求太频繁"],
  [500, "", "生成回复时出错"],
] as const)("对话异常 HTTP %i %s 同时显示操作提示和脱敏的服务端说明", async (status, code, hint) => {
  mockChat()
  await login("sk-err-" + status + code)
  render(<App />)
  await screen.findByRole("combobox")
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { code, message: "渠道说明 sk-private" } }, { status }))
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  await userEvent.setup().type(input, "长文摘要{Enter}")
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain(hint)
  expect(alert.textContent).toContain("HTTP " + status)
  expect(alert.textContent).toContain("渠道说明 [已隐藏]")
  expect(alert.textContent).not.toContain("sk-private")
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" }).value).toBe("长文摘要"))
})

test("对话失败时不覆盖生成期间已输入的下一个问题", async () => {
  mockChat()
  await login("sk-draft")
  let fail!: () => void
  const pending = new Promise<void>((resolve) => {
    fail = resolve
  })
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(async function* () {
    yield { text: "回答中" }
    await pending
    throw new ApiError("network", "断开")
  })
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  await user.type(box(), "最初的问题{Enter}")
  await screen.findByText("回答中")
  await user.type(box(), "下一个问题")
  fail()
  await screen.findByRole("alert")
  expect(box().value).toBe("下一个问题")
})

test.each([false, true])("失败后回车发送，修改问题时追加新消息，是否修改为 %s", async (edit) => {
  const chats = mockChat()
  await login("sk-resend-" + edit)
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(async function* () {
    yield { text: "部分回答" }
    throw new ApiError("model", "模型不可用")
  })
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  await user.type(input(), "试验设计{Enter}")
  await screen.findByRole("alert")
  await waitFor(() => expect(input().value).toBe("试验设计"))
  if (edit) await user.type(input(), "的要点")
  await user.click(input())
  await user.keyboard("{Enter}")
  await screen.findByText("你好，世界")
  expect(chats).toHaveLength(1)
  const questions = chats[0].body.input.filter((item) => item.role === "user")
  expect(questions.map((q) => q.content)).toEqual(edit ? ["试验设计", "试验设计的要点"] : ["试验设计"])
  expect(input().value).toBe("")
})

test("对话返回 401 时优先保留新输入，重新登录再正常退出不会带出之前的草稿", async () => {
  mockChat()
  await login("sk-draft-401")
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  let expire!: () => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => {
    expire = () => resolve(new Response(null, { status: 401 }))
  }))
  const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  await user.type(input(), "第一个问题{Enter}")
  await screen.findByRole("button", { name: "停止生成" })
  await user.type(input(), "刚输入的草稿")
  await act(async () => { expire() })
  await screen.findByRole("button", { name: "重新登录" })
  expect(input().value).toBe("刚输入的草稿")
  expect(authStore.getSession()).toBeNull()
  expect(localStorage.getItem(`new-api-chat:${site.apiBase}:apiKey`)).toBeNull()
  await act(async () => { await login("sk-other-account") })
  await screen.findByRole("combobox")
  expect(input().value).toBe("")
  await act(() => authStore.signOut())
  expect(input().value).toBe("")
  expect(screen.queryByRole("alert")).toBeNull()
})

test("过期后打开无效登录链接，展示最新提示并保留用户在访客页输入的内容", async () => {
  mockChat()
  const session = await login("sk-expired-link")
  render(<App />)
  await screen.findByRole("combobox")
  act(() => expireSession(session))
  await screen.findByRole("button", { name: "重新登录" })
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入问题" })
  await userEvent.setup().type(input, "访客草稿")
  history.replaceState(null, "", "/#key=sk-invalid&url=https%3A%2F%2Fexample.invalid")
  await act(async () => { await authStore.bootstrap() })
  expect(screen.getByRole("alert").textContent).toContain("接口地址不匹配")
  expect(input.value).toBe("访客草稿")
})

test("用户停止不显示错误，保留已生成的回复", async () => {
  mockChat()
  await login("sk-stop")
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(async function* ({ signal }) {
    yield { text: "已生成的内容" }
    await new Promise<void>((_, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("停止", "AbortError")))
    })
  })
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  await user.type(screen.getByRole("textbox", { name: "输入问题" }), "暂停{Enter}")
  await screen.findByText("已生成的内容")
  await user.click(screen.getByRole("button", { name: "停止生成" }))
  await screen.findByRole("button", { name: "发送" })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByText("已生成的内容")).toBeDefined()
})
