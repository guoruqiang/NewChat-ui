import { StrictMode } from "react"
import { AssistantRuntimeProvider, useAuiState, useLocalRuntime } from "@assistant-ui/react"
import { act, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, test, vi } from "vitest"
import { getModelInfo } from "@/config/models"
import { site } from "@/config/site"
import { apiClient } from "@/lib/api/client"
import { login } from "@/test/chat"
import { modelCatalog } from "@/lib/model-catalog"
import { getAccountId } from "@/lib/api/session"
import { ModelPreference, useStoredModel } from "@/lib/model-preference"
import { ModelPicker } from "./model-picker"

const models = ["deepseek-chat", site.defaultModel, "deepseek-reasoner"].map((id) => getModelInfo(id))

function CurrentModel() {
  const id = useAuiState((state) => state.modelContext.modelName)
  return <div data-testid="registered">{id}</div>
}

function PickerTest() {
  const preference = useStoredModel(getAccountId()!)
  const runtime = useLocalRuntime({ run: async () => ({ content: [] }) })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ModelPreference.Provider value={preference}><ModelPicker /></ModelPreference.Provider>
      <CurrentModel />
    </AssistantRuntimeProvider>
  )
}

test("默认选站点模型，按厂商分组，支持搜索厂商和选择模型", async () => {
  await login()
  vi.spyOn(apiClient, "listModels").mockResolvedValue(models)
  const user = userEvent.setup()
  render(<PickerTest />)
  await user.click(await screen.findByRole("combobox", { name: "当前模型 GPT-6.3 Astra 轻度" }))
  const group = await screen.findByRole("group", { name: "DeepSeek" })
  expect(within(group).getAllByRole("option").map((item) => item.textContent))
    .toEqual(["DeepSeek Chat", "DeepSeek Reasoner"])
  const search = screen.getByPlaceholderText("搜索模型或厂商")
  await user.type(search, "OpenAI")
  expect(screen.getAllByRole("option")).toHaveLength(1)
  expect(screen.queryByText("支持图片")).toBeNull()
  await user.type(search, "xyz")
  expect(await screen.findByText("没有匹配的模型")).toBeDefined()
  await user.clear(search)
  await user.click(await screen.findByRole("option", { name: /DeepSeek Reasoner/ }))
  expect(screen.getByTestId("registered").textContent).toBe("deepseek-reasoner")
})

test("旧缓存按新规则分组过滤，渠道名归到 OpenAI，保留手动关闭的图片能力和自定义名称", async () => {
  const session = await login("sk-old-models")
  const key = `new-api-chat:${session.accountId}`
  localStorage.setItem(key + ":model", "gpt-5.5")
  localStorage.setItem(key + ":models", JSON.stringify([
    { id: "gpt-5.5", vendor: "openai", label: "旧版", enabled: true, vision: false },
    { id: "gpt-5.6", vendor: "openai", label: "gpt-5.6", enabled: true, vision: false },
    { id: "gpt-6", vendor: "newapi", label: "gpt-6", enabled: true, vision: false },
    { id: "gpt-6.2-sol", vendor: "OpenAI", label: "我的模型", enabled: true, vision: false, edited: true },
    { id: "gpt-reserve", vendor: "OpenAI", label: "预留", enabled: true, vision: true },
  ]))
  const list = vi.spyOn(apiClient, "listModels")
  const user = userEvent.setup()
  render(<PickerTest />)
  await user.click(await screen.findByRole("combobox", { name: /gpt-6/ }))
  const group = screen.getByRole("group", { name: "OpenAI" })
  expect(screen.getAllByRole("group", { name: /^openai$/i })).toHaveLength(1)
  expect(screen.queryByRole("group", { name: "newapi" })).toBeNull()
  expect(screen.getAllByRole("option")).toHaveLength(2)
  expect(within(group).getAllByRole("option").map(item => item.textContent)).toEqual(["gpt-6", "我的模型"])
  expect(modelCatalog(session).snapshot().models.map(item => item.vision)).toEqual([true, true, true, false, false])
  expect(list).not.toHaveBeenCalled()
})

test("旧模型缓存补齐默认参数，手动覆盖、空强度列表和 PDF 设置在刷新后保留", async () => {
  const session = await login("sk-old-parameters")
  const key = "new-api-chat:" + session.accountId + ":models"
  const old = { vendor: "厂商", label: "旧模型", enabled: true, vision: false, edited: true }
  const manual = { ...old, id: "custom", manual: true, reasoningEfforts: [], sendTemperature: false, pdf: true, contextLimit: 123 }
  localStorage.setItem(key, JSON.stringify([
    { ...old, id: site.defaultModel, pdf: false },
    { ...old, id: "deepseek-chat", reasoning: false, reasoningEfforts: "high", contextLimit: -1, sendTemperature: "false" },
    manual,
  ]))
  const catalog = modelCatalog(session)
  const defaults = { sendTemperature: true, reasoningEfforts: ["low", "medium", "high", "xhigh"], contextLimit: 120000 }
  const expected = [
    { ...old, id: site.defaultModel, pdf: false, ...defaults },
    { ...old, id: "deepseek-chat", reasoning: false, ...defaults }, manual,
  ]
  expect(catalog.snapshot().models).toEqual(expected)
  vi.spyOn(apiClient, "listModels").mockResolvedValue([getModelInfo(site.defaultModel), getModelInfo("deepseek-chat")])
  await catalog.refresh()
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(expected)
  const next = await login("sk-old-parameters")
  expect(modelCatalog(next).snapshot().models).toEqual(expected)
})

test("全部被过滤时不注册模型，可一键恢复，规则按账号独立保存", async () => {
  const list = vi.spyOn(apiClient, "listModels").mockResolvedValue([getModelInfo("gpt-5.5")])
  const user = userEvent.setup()
  await login("sk-legacy")
  const first = render(<PickerTest />)
  const show = await screen.findByRole("button", { name: "显示已过滤的模型" })
  expect(screen.getByTestId("registered").textContent).toBe("")
  await user.click(show)
  await screen.findByRole("combobox", { name: /gpt-5.5/ })
  expect(screen.getByTestId("registered").textContent).toBe("gpt-5.5")
  first.unmount()
  await login("sk-other")
  const other = render(<PickerTest />)
  await screen.findByRole("button", { name: "显示已过滤的模型" })
  other.unmount()
  await login("sk-legacy")
  render(<PickerTest />)
  await screen.findByRole("combobox", { name: /gpt-5.5/ })
  expect(list).toHaveBeenCalledTimes(2)
})

test("旧版默认的 5.6 过滤规则统一升级为 6.0，其他自选规则保留", async () => {
  const session = await login("sk-old-filter")
  const key = `new-api-chat:${session.accountId}:models`
  localStorage.setItem(key + ":filters", JSON.stringify({ minimumGpt: "5.6", hideInternal: true }))
  expect(modelCatalog(session).snapshot().filters).toEqual({ minimumGpt: "6.0", hideInternal: true })
  const other = await login("sk-own-filter")
  localStorage.setItem(`new-api-chat:${other.accountId}:models:filters`, JSON.stringify({ minimumGpt: "5.4", hideInternal: false }))
  expect(modelCatalog(other).snapshot().filters).toEqual({ minimumGpt: "5.4", hideInternal: false })
})

test("恢复用户上次选择，账号之间隔离，模型下架时依次回退到默认和首个模型", async () => {
  const list = vi.spyOn(apiClient, "listModels").mockResolvedValue(models)
  const user = userEvent.setup()
  await login("sk-first")
  const first = render(<PickerTest />)
  await user.click(await screen.findByRole("combobox"))
  await user.click(await screen.findByRole("option", { name: /DeepSeek Chat/ }))
  first.unmount()

  await login("sk-second")
  const second = render(<PickerTest />)
  await screen.findByRole("combobox", { name: /GPT-6.3 Astra/ })
  second.unmount()

  const session = await login("sk-first")
  const restored = render(<PickerTest />)
  await screen.findByRole("combobox", { name: /DeepSeek Chat/ })
  expect(list).toHaveBeenCalledTimes(2)

  list.mockResolvedValueOnce([models[2], models[1]])
  await act(() => modelCatalog(session).refresh())
  await screen.findByRole("combobox", { name: /GPT-6.3 Astra/ })
  expect(screen.getByTestId("registered").textContent).toBe(site.defaultModel)

  list.mockResolvedValueOnce([models[2], getModelInfo("other")])
  await act(() => modelCatalog(session).refresh())
  await screen.findByRole("combobox", { name: /DeepSeek Reasoner/ })
  restored.unmount()
})

test("加载中、请求失败和空列表不注册模型，重试后恢复选择", async () => {
  await login()
  const list = vi.spyOn(apiClient, "listModels")
    .mockRejectedValueOnce(new Error("模拟断网"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(models)
  const user = userEvent.setup()
  render(<StrictMode><PickerTest /></StrictMode>)
  expect(screen.getByText("正在加载模型…")).toBeDefined()
  expect(screen.getByTestId("registered").textContent).toBe("")
  await screen.findByText(/获取模型列表失败.*API 密钥.*分组/)
  expect(screen.getByTestId("registered").textContent).toBe("")
  await user.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByText(/暂无可用的对话模型.*分组/)
  expect(screen.getByTestId("registered").textContent).toBe("")
  await user.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByRole("combobox", { name: /GPT-6.3 Astra/ })
  expect(screen.getByTestId("registered").textContent).toBe(site.defaultModel)
  expect(list).toHaveBeenCalledTimes(3)
})

test("空结果和请求失败都保留已有模型，迟到的响应不会写入其他账号", async () => {
  const session = await login("sk-cache")
  const catalog = modelCatalog(session)
  const list = vi.spyOn(apiClient, "listModels")
    .mockResolvedValueOnce(models)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("断网"))
  await catalog.refresh()
  const key = `new-api-chat:${session.accountId}:models`
  const cached = localStorage.getItem(key)
  expect(cached).toContain("deepseek-chat")
  for (let index = 0; index < 2; index++) {
    await catalog.refresh()
    expect(catalog.snapshot().error).toMatch(/API 密钥.*分组/)
    expect(localStorage.getItem(key)).toBe(cached)
  }
  list.mockImplementationOnce(async () => {
    await login("sk-new-account")
    return [getModelInfo("late")]
  })
  await catalog.refresh()
  expect(localStorage.getItem(key)).toBe(cached)
  expect(JSON.stringify(localStorage)).not.toContain("late")
})
