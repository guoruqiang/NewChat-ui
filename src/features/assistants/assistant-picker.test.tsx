import { AssistantRuntimeProvider, useLocalRuntime } from "@assistant-ui/react"
import { act, render, renderHook, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, test, vi } from "vitest"
import App from "@/app/App"
import { ComposerMenu } from "@/components/assistant-ui/elements/composer-menu"
import { LoginContext } from "@/components/layout/login-context"
import { assistants } from "@/config/assistants"
import * as session from "@/lib/api/session"
import { site } from "@/config/site"
import { modelAdapter } from "@/runtime/model-adapter"
import { login, mockChat } from "@/test/chat"
import { AssistantPicker } from "./assistant-picker"
import { getChatSettings, saveChatSettings } from "./settings"

test("四个内置助手的提示词对当前账号生效，切换账号后相互隔离", async () => {
  const { accountId } = await login("sk-first")
  expect(assistants.map(({ name }) => name)).toEqual(["论文润色", "中英翻译", "代码助手", "概念讲解"])
  for (const { id, systemPrompt } of assistants) {
    expect(saveChatSettings(accountId, { assistantId: id, temperature: 2 })).toBe(true)
    expect(getChatSettings()).toEqual({ assistantId: id, systemPrompt, temperature: 2 })
  }
  const saved = getChatSettings()
  await login("sk-second")
  expect(getChatSettings()).toEqual({})
  expect(saveChatSettings(accountId, { systemPrompt: "过期页面中的修改" })).toBe(false)
  await login("sk-first")
  expect(getChatSettings()).toEqual(saved)
})

test("未登录时隐藏助手并且不读取账号设置", () => {
  vi.spyOn(session, "getAccountId").mockReturnValue(undefined)
  render(<AssistantPicker section="选择助手" onClose={vi.fn()} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
  expect(getChatSettings()).toEqual({})
})

test("忽略损坏的本机数据、过期助手和无效参数", async () => {
  const { accountId } = await login()
  const key = `new-api-chat:${accountId}:settings`
  localStorage.setItem(key, "坏数据")
  expect(getChatSettings()).toEqual({})
  localStorage.setItem(key, JSON.stringify({
    assistantId: "expired", systemPrompt: "过期", temperature: 2.1, contextCount: 1.5,
  }))
  expect(getChatSettings()).toEqual({})
  localStorage.setItem(key, JSON.stringify({ temperature: -1, contextCount: 0 }))
  expect(getChatSettings()).toEqual({})
})

const button = (name: string | RegExp) => screen.getByRole("button", { name })

async function openSettings(user: ReturnType<typeof userEvent.setup>, current: string) {
  await user.click(button("添加附件或设置对话"))
  const picker = await screen.findByRole("menuitem", { name: /选择助手/ })
  expect(picker.textContent).toContain(current)
  await user.click(screen.getByRole("menuitem", { name: "对话设置" }))
  await screen.findByRole("dialog", { name: "设置" })
  await screen.findByRole("region", { name: "对话" })
}

test("从预设切换到自定义，保存零温度和上下文条数，取消不生效，恢复默认可清空", async () => {
  await login()
  const user = userEvent.setup()
  mockChat()
  const first = render(<App />)
  await screen.findByRole("combobox")
  await openSettings(user, "默认助手")
  await user.click(button("个性化"))
  await user.click(await screen.findByRole("button", { name: "中英翻译" }))
  const prompt = screen.getByLabelText<HTMLTextAreaElement>("系统提示词")
  expect(prompt.value).toBe(assistants[1].systemPrompt)
  await user.clear(prompt)
  expect(button("保存").hasAttribute("disabled")).toBe(true)
  await user.type(prompt, "逐段翻译")
  expect(button("自定义").getAttribute("aria-pressed")).toBe("true")
  await user.click(button("对话"))
  expect(screen.getByLabelText<HTMLTextAreaElement>("系统提示词").value).toBe("逐段翻译")
  await user.click(screen.getByRole("switch", { name: "自定义温度" }))
  const slider = screen.getByRole("slider", { name: "自定义温度" })
  slider.focus()
  await user.keyboard("{Home}")
  const count = screen.getByLabelText("上下文条数")
  await user.type(count, "0")
  expect(button("保存").hasAttribute("disabled")).toBe(true)
  await user.click(button("个性化"))
  expect(screen.getByRole("alert").textContent).toContain("上下文条数")
  expect(button("保存").hasAttribute("disabled")).toBe(true)
  await user.click(button("对话"))
  const contextCount = screen.getByLabelText("上下文条数")
  await user.clear(contextCount)
  await user.type(contextCount, "3")
  expect(getChatSettings()).toEqual({})
  await user.click(button("保存"))
  const saved = { assistantId: "custom", systemPrompt: "逐段翻译", temperature: 0, contextCount: 3 }
  expect(getChatSettings()).toEqual(saved)
  first.unmount()

  render(<App />)
  await screen.findByRole("combobox")
  await openSettings(user, "自定义")
  await user.click(await screen.findByRole("button", { name: "恢复默认" }))
  await user.click(button("取消"))
  expect(getChatSettings()).toEqual(saved)
  await openSettings(user, "自定义")
  await user.click(button("恢复默认"))
  await user.click(button("保存"))
  expect(getChatSettings()).toEqual({})
})

test("保存失败时保留修改并允许重试", async () => {
  await login()
  const user = userEvent.setup()
  mockChat()
  render(<App />)
  await screen.findByRole("combobox")
  await openSettings(user, "默认助手")
  await user.click(button("个性化"))
  await user.click(await screen.findByRole("button", { name: "代码助手" }))
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("空间不足", "QuotaExceededError")
  })
  await user.click(button("保存"))
  expect(screen.getByRole("alert").textContent).toContain("设置保存失败")
  expect(getChatSettings()).toEqual({})
  await user.click(button("保存"))
  expect(getChatSettings().systemPrompt).toBe(assistants[2].systemPrompt)
})

test("单独选择助手、修改或重置提示词，保留已有温度和上下文条数", async () => {
  const { accountId } = await login()
  const sampling = { temperature: 0, contextCount: 3 }
  saveChatSettings(accountId, sampling)
  const user = userEvent.setup()
  mockChat()
  render(<App />)
  await screen.findByRole("combobox")

  async function open(section: "选择助手" | "自定义提示词") {
    await user.click(button("添加附件或设置对话"))
    await user.click(await screen.findByRole("menuitem", { name: new RegExp(section) }))
    await screen.findByRole("dialog", { name: "设置" })
    await screen.findByRole("region", { name: "个性化" })
    const prompt = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "系统提示词" })
    expect(screen.queryByRole("switch", { name: "自定义温度" })).toBeNull()
    expect(screen.queryByRole("spinbutton", { name: "上下文条数" })).toBeNull()
    return prompt
  }

  await open("选择助手")
  await user.click(button("概念讲解"))
  await user.click(button("保存"))
  expect(getChatSettings()).toEqual({ ...sampling, assistantId: "explain", systemPrompt: assistants[3].systemPrompt })
  const prompt = await open("自定义提示词")
  expect(prompt.value).toBe(assistants[3].systemPrompt)
  await user.clear(prompt)
  expect(button("保存").hasAttribute("disabled")).toBe(true)
  await user.type(prompt, "先举例")
  await user.click(button("保存"))
  expect(getChatSettings()).toEqual({ ...sampling, assistantId: "custom", systemPrompt: "先举例" })
  await open("自定义提示词")
  await user.click(button("恢复默认"))
  await user.click(button("保存"))
  expect(getChatSettings()).toEqual(sampling)
})

test("修改设置后，同一对话的下一次请求使用新提示词、温度和上下文条数", async () => {
  const { accountId } = await login()
  const chats = mockChat()
  const { result } = renderHook(() => useLocalRuntime(modelAdapter))
  render(
    <AssistantRuntimeProvider runtime={result.current}>
      <LoginContext.Provider value={vi.fn()}><ComposerMenu signedIn /></LoginContext.Provider>
    </AssistantRuntimeProvider>,
  )
  const thread = result.current.thread
  act(() => {
    result.current.registerModelContextProvider({
      getModelContext: () => ({ config: { modelName: site.defaultModel } }),
    })
    thread.append("第一条")
  })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
  expect(chats[0].body).not.toHaveProperty("temperature")
  expect(chats[0].body.input).toEqual([{ role: "user", content: "第一条" }])
  saveChatSettings(accountId, { assistantId: "explain", temperature: 0.4, contextCount: 1 })
  act(() => { thread.append("第二条") })
  await waitFor(() => expect(chats).toHaveLength(2))
  expect(chats[1].body).toMatchObject({
    temperature: 0.4,
    input: [
      { role: "system", content: assistants[3].systemPrompt },
      { role: "user", content: "第二条" },
    ],
  })
})
