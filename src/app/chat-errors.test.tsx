import { expect, test, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { site } from "@/config/site"
import { authStore, expireSession } from "@/features/auth/auth-store"
import { apiClient } from "@/lib/api/client"
import { ApiError, type ApiErrorKind } from "@/lib/types"
import { login, mockChat, sse } from "@/test/chat"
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
    const dialog = await screen.findByRole("dialog", { name: "登录" })
    await user.click(within(dialog).getByRole("button", { name: "使用 New API 登录" }))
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

test.each([0, 360])("指定自带搜索的错误只显示一次状态和脱敏原因，不恢复请求编号（附加 %i 字）", async length => {
  mockChat()
  await login("sk-hosted-error-" + length)
  const original = apiClient.streamChat
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(request =>
    original({ ...request, builtinSearch: true, requiredTools: ["web_search"] }))
  render(<App />)
  await screen.findByRole("combobox")
  const message = "服务过载 sk-fake " + "忙".repeat(length) + "(request id: ID123)"
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ output: [
    { type: "web_search_call", status: "failed", error: { message } },
    { type: "message", content: [{ type: "output_text", text: "已有正文" }] },
  ] }))
  await userEvent.setup().type(screen.getByRole("textbox", { name: "输入问题" }), "查天气{Enter}")
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("自带搜索失败：HTTP 200 服务过载 [已隐藏]")
  expect(alert.textContent?.match(/HTTP 200/g)).toHaveLength(1)
  expect(alert.textContent?.match(/服务过载/g)).toHaveLength(1)
  expect(alert.textContent).not.toMatch(/sk-fake|request id|ID123/)
  expect(screen.getByText("已有正文")).toBeDefined()
})

test.each([
  ["context_length_exceeded", "button", "只保留最近几轮后重新发送"],
  ["insufficient_user_quota", "link", "去充值"],
])("搜索回退被 %s 拒绝后同时保留独立搜索说明和对应操作", async (code, role, action) => {
  mockChat()
  await login("sk-search-" + code)
  render(<App />)
  await screen.findByRole("combobox")
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ output: [
      { type: "function_call", name: "web_run", arguments: '{"search_query":[{"q":"天气"}]}', call_id: "s" },
    ] }))
    .mockResolvedValueOnce(Response.json({ message: "独立搜索未开放 sk-hidden" }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ success: false, code, message: "拒绝续答 sk-private" }))
  await userEvent.setup().type(screen.getByRole("textbox", { name: "输入问题" }), "查天气{Enter}")
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("HTTP 200 拒绝续答 [已隐藏]")
  expect(screen.getByRole(role, { name: action })).toBeDefined()
  const text = document.body.textContent
  expect(text?.match(/HTTP 404 独立搜索未开放 \[已隐藏\]/g)).toHaveLength(1)
  expect(text?.match(/拒绝续答/g)).toHaveLength(1)
  expect(text).not.toMatch(/sk-private|sk-hidden/)
})

async function fallbackAlert(response: Response, forced: boolean) {
  const chats = mockChat()
  await login("sk-hosted-fallback-" + forced)
  const original = apiClient.streamChat
  vi.spyOn(apiClient, "streamChat").mockImplementationOnce(request =>
    original({ ...request, builtinSearch: false, requiredTools: forced ? ["web_search"] : [] }))
  render(<App />)
  await screen.findByRole("combobox")
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ output: [
      { type: "function_call", name: "web_run", arguments: '{"search_query":[{"q":"天气"}]}', call_id: "s" },
    ] }))
    .mockResolvedValueOnce(Response.json({ message: "独立搜索未开放 sk-hidden" }, { status: 404 }))
    .mockResolvedValueOnce(response)
  await userEvent.setup().type(screen.getByRole("textbox", { name: "输入问题" }), "查天气{Enter}")
  const alert = await screen.findByRole("alert")
  const text = document.body.textContent
  expect(text?.match(/HTTP 404 独立搜索未开放 \[已隐藏\]/g)).toHaveLength(1)
  expect(text).not.toMatch(/sk-hidden|sk-fake/)
  expect(chats).toHaveLength(0)
  return { alert, text }
}

const partialErrors = [true, false].flatMap(forced => [true, false].map(refused => ({ forced, refused })))
test.each(partialErrors)("回退已输出正文后错误只显示一次，保留前次失败和正文（必用 $forced，明确拒绝 $refused）", async ({ forced, refused }) => {
  const { text, alert } = await fallbackAlert(new Response(sse([
    { type: "response.output_text.delta", delta: "部分正文" },
    ...refused ? [{ type: "response.failed", response: { error: { message: "整轮被拒绝 sk-fake (request id: sid)" } } }] : [],
  ])), forced)
  if (refused) expect(alert.textContent).toContain("HTTP 200 整轮被拒绝 [已隐藏]")
  else expect(alert.textContent).toContain("对话未完整返回")
  if (refused) expect(text?.match(/整轮被拒绝/g)).toHaveLength(1)
  else {
    expect(text?.match(/对话未完整返回/g)).toHaveLength(1)
    expect(text).toMatch(/自带搜索.*未完整返回/)
  }
  expect(text).toContain("部分正文")
})

const networkErrors = [true, false].flatMap(forced => [true, false].map(fragment => ({ forced, fragment })))
test.each(networkErrors)("回退正文前断线只显示一次 HTTP 与原因，保留重试（必用 $forced，工具分片 $fragment）", async ({ forced, fragment }) => {
  const event = { type: "response.output_item.added", item: { type: "function_call", name: "generate_image", call_id: "draw" } }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (fragment) controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"))
    },
    pull(controller) { controller.error(new TypeError("sk-fake")) },
  })
  const { text, alert } = await fallbackAlert(new Response(body), forced)
  expect(text).toContain("HTTP 200 网络连接中断")
  expect(text?.match(/HTTP 200/g)).toHaveLength(1)
  expect(text?.match(/网络连接中断/g)).toHaveLength(1)
  expect(alert.textContent).toContain("重试")
  expect(screen.getByRole("button", { name: "重试" })).toBeDefined()
})

const pairedErrors = [true, false].flatMap(context => [true, false].map(same => ({ context, same })))
test.each(pairedErrors)("检索和对话被拒绝时按原因去重并保留原操作（上下文超限 $context，同因 $same）", async ({ context, same }) => {
  const error = { code: context ? "context_length_exceeded" : "disabled", message: "对话被拒绝 sk-fake" }
  const { text, alert } = await fallbackAlert(new Response(sse([
    { type: "response.web_search_call.failed", error: same ? error : { message: "检索被禁 sk-hidden" } },
    ...context ? [] : [{ type: "response.output_text.delta", delta: "部分正文" }],
    { type: "response.failed", response: { error } },
  ])), true)
  expect(alert.textContent).toContain("HTTP 200 对话被拒绝 [已隐藏]")
  expect(text?.match(/对话被拒绝/g)).toHaveLength(1)
  if (!same) expect(text?.match(/HTTP 200 检索被禁 \[已隐藏\]/g)).toHaveLength(1)
  if (!context) expect(text).toContain("部分正文")
  expect(screen.getByRole("button", { name: context ? "只保留最近几轮后重新发送" : "重试" })).toBeDefined()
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
