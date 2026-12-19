import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { site } from "@/config/site"
import * as settings from "@/features/assistants/settings"
import { ApiError } from "@/lib/types"
import { apiClient } from "@/lib/api/client"
import { login, mockChat, sse } from "@/test/chat"
import { modelAdapter } from "./model-adapter"

function renderThread(modelName: string) {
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
      getModelContext: () => ({ config: { modelName } }),
    })
  })
  return result.current.thread
}

const image = "data:image/png;base64,YQ=="
const photo = {
  name: "样本.png",
  type: "image",
  content: [{ type: "image" as const, image }],
}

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
    input: [
      { role: "system", content: "简要回答" },
      { role: "user", content: [
        { type: "input_text", text: "介绍样本" },
        { type: "input_image", image_url: image },
        { type: "input_text", text: "样本说明" },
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
    content: [{ type: "reasoning", text: "前提" }, { type: "text", text: "部分回答" }],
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
