import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { site } from "@/config/site"
import { getModelInfo } from "@/config/models"
import { modelCatalog } from "@/lib/model-catalog"
import * as settings from "@/features/assistants/settings"
import { ApiError } from "@/lib/types"
import { getSession } from "@/lib/api/session"
import { apiClient } from "@/lib/api/client"
import { login, mockChat, sse } from "@/test/chat"
import { mockTurns, taskInput } from "@/test/tasks"
import { rememberRecovery, scopeOf } from "./tasks/recovery"
import { initialState } from "./tasks/state"
import { createFollowUps, createModelAdapter, modelAdapter } from "./model-adapter"

function renderThread(modelName: string, reasoningEffort?: string) {
  // 模拟界面线的异常边界，断言能捕获原始 ApiError。
  const boundary: ChatModelAdapter = {
    async *run(options) {
      try {
        const result = modelAdapter.run(options)
        if (Symbol.asyncIterator in result) yield* result
        else yield await result
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        yield {
          status: {
            type: "incomplete", reason: "error",
            error: { kind: error.kind, message: error.message, caught: true },
          },
        }
      }
    },
  }
  const { result } = renderHook(() => useLocalRuntime(boundary))
  render(<AssistantRuntimeProvider runtime={result.current}><div /></AssistantRuntimeProvider>)
  act(() => {
    result.current.registerModelContextProvider({
      getModelContext: () => ({ config: { modelName, reasoningEffort } }),
    })
  })
  return result.current.thread
}

test("任务未完成不追问，异常结构仍保留 HTTP 状态和脱敏后的说明", async () => {
  await login()
  const thread = renderThread(site.defaultModel)
  mockChat()
  act(() => { thread.append("测试") })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
  const messages = thread.getState().messages
  const last = messages.at(-1)!
  if (last.role !== "assistant") throw new Error("缺少回答")
  const suggestion = createFollowUps()
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  suggestion.start(site.defaultModel)
  const failed = { ...last, content: [...last.content, { type: "data" as const, name: "task", data: { phase: "failed" } }] }
  expect(await suggestion.generate({ messages: [messages[0], failed] })).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
  for (const output of [false, [null], [{ type: "message", content: {} }], [{ type: "message", content: [null] }]]) {
    fetch.mockResolvedValueOnce(Response.json({ output, message: "请核查 sk-test" }))
    suggestion.start(site.defaultModel)
    const result = await suggestion.generate({ messages })
    expect(result[0].custom).toEqual({ messageId: last.id, error: "HTTP 200 请核查 [已隐藏]" })
  }
})

test("追问只为本次成功回答请求一次，空结果提示错误，401 沿用登录失效处理", async () => {
  await login()
  const thread = renderThread(site.defaultModel)
  mockChat()
  act(() => { thread.append("测试") })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ output: [] }))
    .mockResolvedValueOnce(Response.json({ error: { message: "请检查 sk-test" } }, { status: 401 }))
  vi.stubGlobal("fetch", fetch)
  const suggestion = createFollowUps()
  const messages = thread.getState().messages
  expect(await suggestion.generate({ messages })).toEqual([])
  suggestion.start(site.defaultModel)
  expect(await suggestion.generate({ messages: messages.slice(0, 1) })).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
  suggestion.start(site.defaultModel)
  const result = await suggestion.generate({ messages })
  expect(result[0].custom).toEqual({ messageId: messages[1].id, error: "HTTP 200" })
  expect(await suggestion.generate({ messages })).toEqual([])
  expect(fetch).toHaveBeenCalledOnce()
  suggestion.start(site.defaultModel)
  expect(await suggestion.generate({ messages })).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(getSession()).toBeNull()
})

const image = "data:image/png;base64,YQ=="
const photo = {
  name: "样本.png",
  type: "image",
  content: [{ type: "image" as const, image }],
}

test("仅按模型允许的温度和思考强度发送，保留零温度，旧版保存的接口选择不再生效", async () => {
  const session = await login()
  vi.spyOn(settings, "getChatSettings").mockReturnValue({ temperature: 0 })
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ output: [{ type: "message", content: [{ text: "回复" }] }] }))
  vi.stubGlobal("fetch", fetch)
  for (const [reasoning, reasoningEfforts, effort, sendTemperature, effective] of [
    [true, ["high"], "high", true, "high"], [true, ["medium"], "high", false, undefined],
    [true, [], "medium", false, undefined], [false, ["high"], "high", true, undefined],
    [true, ["high"], "auto", true, undefined],
  ] as const) {
    modelCatalog(session).save([Object.assign({ protocol: "chat" }, getModelInfo(site.defaultModel), {
      enabled: true, reasoning, reasoningEfforts: [...reasoningEfforts], sendTemperature,
    })])
    const thread = renderThread(site.defaultModel, effort)
    act(() => { thread.append("测试") })
    await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
    const [url, init] = fetch.mock.calls.at(-1)!
    expect(url).toBe(site.apiBase + "/v1/responses")
    const body = JSON.parse(String(init?.body))
    if (sendTemperature) expect(body.temperature).toBe(0)
    else expect(body).not.toHaveProperty("temperature")
    expect(body.reasoning).toEqual(effective && { effort: effective, summary: "auto" })
  }
})

test("旧版用聊天补全接口开始的任务按原接口接着做完", async () => {
  const input = await taskInput("chat", { model: site.defaultModel })
  modelCatalog(input.session).save([{ ...getModelInfo(site.defaultModel), enabled: true }])
  const state = { ...initialState(input), phase: "interrupted" as const, scope: await scopeOf(input) }
  const runConfig = { custom: { mode: "work", resumeTask: true } }
  rememberRecovery(runConfig, { state, content: [], release() {} })
  const bodies = mockTurns("chat", "接着做完")
  const run = createModelAdapter(() => undefined, () => "thread").run({
    messages: input.messages, runConfig, abortSignal: input.request.signal, context: { config: { modelName: site.defaultModel } },
    unstable_assistantMessageId: "next", unstable_getMessage: () => input.messages[0] as never,
  })
  let last
  if (Symbol.asyncIterator in run) for await (const result of run) last = result
  expect(JSON.stringify(last)).toContain("接着做完")
  expect(bodies).toHaveLength(1)
  expect(JSON.parse(bodies[0])).toHaveProperty("messages")
})

test.each([1, 3, 20, undefined])("只保留最近几轮不扩大原设置 %s，搜索与对话共用本次条数", async contextCount => {
  await login()
  vi.spyOn(settings, "getChatSettings").mockReturnValue({ contextCount, systemPrompt: "指令" })
  const stream = vi.spyOn(apiClient, "streamChat").mockImplementation(async function* () { yield { text: "结果" } })
  const thread = renderThread(site.defaultModel)
  act(() => {
    for (const text of ["旧1", "旧2", "旧3", "旧4", "旧5", "旧6"]) {
      thread.append({ role: "user", content: [{ type: "text", text }], startRun: false })
    }
    thread.composer.setRunConfig({ custom: { recentOnly: true, requiredTools: ["web_search"] } })
    thread.composer.setText("现在的问题")
    thread.composer.send()
  })
  await waitFor(() => expect(stream).toHaveBeenCalledOnce())
  const request = stream.mock.calls[0][0]
  expect(request.messages.map(msg => msg.content)).toEqual([
    "指令", ...["旧3", "旧4", "旧5", "旧6", "现在的问题"].slice(-(contextCount ?? 5)),
  ])
  expect(request.searchInput?.map(item => item.text)).toEqual(contextCount === 1 ? ["现在的问题"] : ["旧6", "现在的问题"])
  expect(request.requiredTools).toEqual(["web_search"])
})

test("真实运行时将正文和附件传给适配器，按本轮设置组装请求", async () => {
  await login()
  const chats = mockChat()
  const thread = renderThread(site.defaultModel)
  act(() => { thread.append({ role: "user", content: [{ type: "text", text: "旧问题" }], startRun: false }) })
  vi.spyOn(settings, "getChatSettings").mockReturnValue({
    systemPrompt: "简要回答", temperature: 0, contextCount: 1,
  })
  await act(async () => {
    thread.composer.setText("介绍样本")
    await thread.composer.addAttachment(photo)
    await thread.composer.addAttachment({
      name: "说明.txt",
      type: "document",
      content: [{ type: "text", text: "样本说明" }],
    })
    thread.composer.send()
  })
  await waitFor(() => expect(chats).toHaveLength(1))
  expect(chats[0].body).toMatchObject({
    model: site.defaultModel,
    temperature: 0,
    instructions: "简要回答",
    input: [
      { role: "user", content: [
        { type: "input_text", text: "介绍样本" },
        { type: "input_image", image_url: image },
        { type: "input_text", text: "样本说明" },
        { type: "input_text", text: "［用户上传 img1］" },
      ] },
    ],
  })
})

test("模型不支持图片时保留问题并提示切换，不发送请求", async () => {
  await login()
  const chats = mockChat()
  const thread = renderThread("deepseek-chat")
  await act(async () => {
    thread.composer.setText("分析图片")
    await thread.composer.addAttachment(photo)
    thread.composer.send()
  })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status).toMatchObject({
    reason: "error", error: { kind: "model" },
  }))
  expect(thread.getState().messages[0].content).toContainEqual({ type: "text", text: "分析图片" })
  expect(chats).toHaveLength(0)
})

test("流中报错保留已有的思考和正文，界面能读到错误分类", async () => {
  await login()
  vi.stubGlobal("fetch", vi.fn(async () => new Response(sse([
    { type: "response.reasoning_summary_text.delta", delta: "前提" },
    { type: "response.output_text.delta", delta: "部分" },
    { type: "response.output_text.delta", delta: "回答" },
    { error: { code: "insufficient_user_quota" } },
  ]))))
  const thread = renderThread(site.defaultModel)
  act(() => { thread.append("问题") })
  await waitFor(() => expect(thread.getState().messages.at(-1)).toMatchObject({
    // 用时从提问算到正文开始。
    content: [{ type: "reasoning", text: "前提", timing: { startedAt: expect.any(Number), completedAt: expect.any(Number) } },
      { type: "text", text: "部分回答" }],
    status: {
      type: "incomplete",
      reason: "error",
      error: { kind: "quota", caught: true, message: expect.stringContaining("余额不足") },
    },
  }))
})

test("联网请求尊重上下文条数，不把系统指令、文件和图片一起发给搜索接口", async () => {
  await login()
  const web = {
    type: "function_call", namespace: "web", name: "run", call_id: "search1",
    arguments: JSON.stringify({ search_query: [{ q: "样本公开资料" }] }),
  }
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ output: [web] }))
    .mockResolvedValueOnce(Response.json({ output: "公开资料", results: [{ url: "https://example.test/page" }] }))
    .mockResolvedValueOnce(Response.json({ output: [{ type: "message", content: [{ text: "查阅结果" }] }] }))
  vi.stubGlobal("fetch", fetchMock)
  const thread = renderThread(site.defaultModel)
  act(() => { thread.append({ role: "user", content: [{ type: "text", text: "更早的消息" }], startRun: false }) })
  vi.spyOn(settings, "getChatSettings").mockReturnValue({ systemPrompt: "内部提示词", contextCount: 1 })
  await act(async () => {
    thread.composer.setText("查询样本公开资料")
    await thread.composer.addAttachment(photo)
    await thread.composer.addAttachment({
      name: "内部记录.txt", type: "document", content: [{ type: "text", text: "内部记录的正文" }],
    })
    thread.composer.send()
  })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
  expect(fetchMock).toHaveBeenCalledTimes(3)
  const [url, init] = fetchMock.mock.calls[1]
  expect(url).toBe(site.apiBase + "/v1/alpha/search")
  expect(JSON.parse(String(init?.body)).input).toEqual([
    { type: "message", role: "user", content: [{ type: "input_text", text: "查询样本公开资料" }] },
  ])
  expect(String(init?.body)).not.toMatch(/内部记录|更早的消息|内部提示词|base64/)
  expect(thread.getState().messages.at(-1)?.content).toMatchObject([
    { type: "text", text: "查阅结果" }, { type: "source", url: "https://example.test/page" },
  ])
})

test("搜索回退只记在发起提问的账号与模型，忽略旧的账号级记录", async () => {
  const first = await login()
  localStorage.setItem("new-api-chat:" + first.accountId + ":search-mode", "builtin")
  const requests = vi.spyOn(apiClient, "streamChat").mockImplementation(async function* () {
    yield { text: "回答" }
  })
  async function ask(model: string) {
    const thread = renderThread(model)
    act(() => { thread.append("问题") })
    await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
    return requests.mock.calls.at(-1)![0]
  }
  const request = await ask(site.defaultModel)
  expect(request.builtinSearch).toBe(false)
  await login("sk-another")
  request.onSearchMode!("builtin")
  expect((await ask(site.defaultModel)).builtinSearch).toBe(false)
  await login()
  expect((await ask("deepseek-chat")).builtinSearch).toBe(false)
  expect((await ask(site.defaultModel)).builtinSearch).toBe(true)
})

test("运行结果续问不重发旧图片或授予编辑权，联网和新图生成仍可用", async () => {
  const session = await login()
  modelCatalog(session).save([{ ...getModelInfo(site.defaultModel), enabled: true, tools: false }])
  const chats = mockChat()
  const thread = renderThread(site.defaultModel)
  await act(async () => {
    thread.composer.setText("介绍图片")
    await thread.composer.addAttachment(photo)
    thread.composer.send()
  })
  await waitFor(() => expect(thread.getState().messages.at(-1)?.status?.type).toBe("complete"))
  expect(chats[0].body).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: "edit_image" })]) })
  act(() => thread.append({ role: "user", content: [{ type: "text", text: "计算结果" }], metadata: { custom: { runOutput: true } } }))
  await waitFor(() => expect(chats).toHaveLength(2))
  expect(JSON.stringify(chats[1].body)).not.toContain(image)
  expect(chats[1].body).toMatchObject({ tools: [{ name: "web_run" }, { name: "generate_image" }] })
})

test("扫描 PDF 页仍随提问发送，编辑编号只分给普通图片", async () => {
  await login()
  const chats = mockChat()
  const thread = renderThread(site.defaultModel)
  const scan = {
    name: "扫描件.pdf", type: "document", contentType: "application/pdf",
    info: { scanned: true, scanPages: 1, characters: 0 },
    content: [{ type: "image" as const, image: "data:image/png;base64,Yg==" }],
  }
  await act(async () => {
    thread.composer.setText("读文件，修改样本图片")
    await thread.composer.addAttachment(scan)
    await thread.composer.addAttachment(photo)
    thread.composer.send()
  })
  await waitFor(() => expect(chats).toHaveLength(1))
  expect(chats[0].body.input[0].content).toEqual(expect.arrayContaining([
    { type: "input_image", image_url: scan.content[0].image }, { type: "input_image", image_url: image },
  ]))
  expect(chats[0].body).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({
    name: "edit_image", parameters: expect.objectContaining({ properties: expect.objectContaining({
      image_id: { type: "string", enum: ["img1"] },
    }) }),
  })]) })
})
