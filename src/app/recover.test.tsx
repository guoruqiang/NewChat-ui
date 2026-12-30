import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { configureSite, site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { event, say, startBackend, type Backend, type Call } from "@/test/backend"
import { login } from "@/test/chat"
import { installLocks } from "@/test/locks"
import { testConfig } from "@/test/site"
import { pace } from "@/lib/recovery"
import { listReplies, liveReplies } from "@/lib/reply-jobs"
import { settledReplies } from "@/lib/storage"
import App from "./App"

let backend: Backend
let locks: ReturnType<typeof installLocks>
let count = 0
beforeAll(async () => { backend = await startBackend(() => {}) })
afterAll(() => backend.close())
beforeEach(() => {
  Object.assign(pace, { publish: 10, settle: 30 })
  configureSite({ ...testConfig, backend: true }, location.origin)
  locks = installLocks()
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => backend.fetch(path, init))
})
afterEach(() => {
  locks.remove()
  configureSite(testConfig, location.origin)
})

let chats: Call[]
/** 模型列表和余额照常回答，对话交给测试。 */
function serve(answer: (call: Call) => unknown) {
  chats = []
  backend.answer(call => {
    const json = (value: object) => call.res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (call.path === "/v1/models") return json({ data: [{ id: site.defaultModel, owned_by: "测试", supported_endpoint_types: ["openai"] }] })
    if (call.path === "/api/usage/token/") return json({ data: {} })
    chats.push(call)
    return answer(call)
  })
}
const text = (call: Call, delta: string) => call.res.write(event({ type: "response.output_text.delta", delta }))
const finish = (call: Call) => call.res.end(event({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 2 } } }))

async function ask(question: string) {
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  await user.type(await screen.findByRole("textbox"), question + "{Enter}")
  await waitFor(() => expect(chats).toHaveLength(1))
  return user
}
/** 关掉页面再打开。 */
async function reopen() {
  cleanup()
  await waitFor(() => expect(locks.held.size).toBe(0))
  liveReplies.clear()
  settledReplies.clear()
  await authStore.bootstrap()
  render(<App />)
  return userEvent.setup()
}

test("生成中关掉页面，重新打开后自动回到原对话接着显示，直到完整结束，只请求一次", async () => {
  serve(call => {
    call.res.writeHead(200, { "content-type": "text/event-stream" })
    text(call, "从前有座山，")
  })
  const { accountId } = await login("sk-reopen-" + ++count)
  await ask("讲一个长故事")
  await screen.findByText("从前有座山，", { exact: false })
  await reopen()
  await screen.findByText("正在取回原回答。")
  // 与正常生成时一样显示停止按钮，不显示重试。
  await screen.findByRole("button", { name: "停止生成" })
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull()
  text(chats[0], "山里有座庙。")
  await screen.findByText("从前有座山，山里有座庙。")
  finish(chats[0])
  await waitFor(() => expect(screen.queryByText("正在取回原回答。")).toBeNull())
  await screen.findByText("从前有座山，山里有座庙。")
  await waitFor(() => expect(screen.queryByRole("button", { name: "停止生成" })).toBeNull())
  expect(screen.queryByText(/回复未完成/)).toBeNull()
  expect(chats).toHaveLength(1)
  await waitFor(async () => expect(await listReplies(accountId)).toEqual([]))
})

test("取回时可以停止，保留已收到的内容，之后可以继续提问", async () => {
  serve(call => {
    call.res.writeHead(200, { "content-type": "text/event-stream" })
    text(call, "很长的回答")
  })
  await login("sk-reopen-" + ++count)
  await ask("问题一")
  await screen.findByText("很长的回答", { exact: false })
  const user = await reopen()
  await screen.findByText("很长的回答", { exact: false })
  await user.click(await screen.findByRole("button", { name: "停止生成" }))
  await waitFor(() => expect(screen.queryByText("正在取回原回答。")).toBeNull())
  await waitFor(() => expect(chats[0].closed).toBe(true))
  await screen.findByText("很长的回答", { exact: false })
  serve(call => say(call, ["新的回答"]))
  await user.type(await screen.findByRole("textbox"), "问题二{Enter}")
  await screen.findByText("新的回答")
  expect(chats[0].body).toContain("很长的回答")
})

test("离开期间已生成完，打开后直接显示完整回答，不出现未完成的提示", async () => {
  serve(call => call.res.writeHead(200, { "content-type": "text/event-stream" }))
  await login("sk-reopen-" + ++count)
  await ask("问题三")
  cleanup()
  text(chats[0], "已经写好了")
  finish(chats[0])
  await reopen()
  await screen.findByText("已经写好了")
  await waitFor(() => expect(screen.queryByRole("button", { name: "停止生成" })).toBeNull())
  expect(screen.queryByText(/回复未完成/)).toBeNull()
})

// 中高强度会自动进入工作模式。
async function work(question: string) {
  const { accountId } = await login("sk-reopen-" + ++count)
  localStorage.setItem("new-api-chat:" + accountId + ":effort", "high")
  await ask(question)
  await waitFor(() => expect(chats).toHaveLength(2))
}
const tool = (call: Call, name: string, args: object, id: string) => call.res.end(event({ type: "response.completed", response: { output: [
  { type: "function_call", id: "f" + id, call_id: id, name, arguments: JSON.stringify(args), status: "completed" },
] } }))

test("工作任务的最终答复在离开期间写完，回来后直接完成，不再请求模型", async () => {
  serve(call => {
    call.res.writeHead(200, { "content-type": "text/event-stream" })
    if (chats.length === 1) tool(call, "calculate", { a: 1, b: 2, operation: "add" }, "one")
    else text(call, "核对结果")
  })
  await work("核对一下费用")
  await reopen()
  await screen.findByText("正在取回原回答。")
  text(chats[1], "是 3 元")
  finish(chats[1])
  await screen.findByText("核对结果是 3 元")
  await waitFor(() => expect(screen.queryByText("正在取回原回答。")).toBeNull())
  expect(screen.queryByRole("button", { name: "从已保存步骤继续" })).toBeNull()
  expect(chats).toHaveLength(2)
})

test("离开期间模型要求继续调用工具，回来后自动接着做，不必确认", async () => {
  serve(call => {
    call.res.writeHead(200, { "content-type": "text/event-stream" })
    if (chats.length === 1) tool(call, "calculate", { a: 1, b: 2, operation: "add" }, "one")
    if (chats.length === 3) { text(call, "全部核对完成"); finish(call) }
  })
  await work("核对两笔费用")
  await reopen()
  await screen.findByText("正在取回原回答。")
  tool(chats[1], "calculate", { a: 3, b: 4, operation: "add" }, "two")
  await screen.findByText("全部核对完成")
  expect(chats).toHaveLength(3)
  // 已完成的步骤带进下一轮，不重做。
  expect(chats[2].body).toContain("\\\"output\\\":\\\"3\\\"")
})
