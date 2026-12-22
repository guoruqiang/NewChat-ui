import { expect, test, vi } from "vitest"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { get, keys, set } from "idb-keyval"
import { site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { login } from "@/test/chat"
import { storage } from "@/lib/storage"
import App from "./App"

// 回答分段到达，由测试决定何时继续、正常结束或断开。
function controlledChat() {
  const encoder = new TextEncoder()
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const started = vi.fn()
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === site.apiBase + "/v1/models") {
      return Response.json({ data: [{ id: site.defaultModel, owned_by: "测试", supported_endpoint_types: ["openai"] }] })
    }
    if (url === site.apiBase + "/api/usage/token/") return Response.json({ data: {} })
    if (url !== site.apiBase + "/v1/responses") throw new Error("请求地址不符")
    started()
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller } }),
      { headers: { "Content-Type": "text/event-stream" } })
  }))
  const send = (event: object) => stream.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"))
  return {
    started,
    text: (delta: string) => send({ type: "response.output_text.delta", delta }),
    finish() {
      send({ type: "response.completed" })
      stream.close()
    },
    drop: () => stream.error(new TypeError("Load failed")),
  }
}

// 同一账号在各个测试间共用本机存储，按提问找到本测试的会话。
let question = ""
async function messagesKey(accountId: string) {
  const prefix = `new-api-chat:${accountId}:messages:`
  for (const key of await keys<string>()) {
    if (key.startsWith(prefix) && (await get<string>(key))?.includes(question)) return key
  }
}

// 按运行时的读法合并生成中的存档。
async function stored(accountId: string) {
  const key = await messagesKey(accountId)
  return key ? JSON.parse((await storage.getItem(key)) ?? "{}") : undefined
}

async function ask(text: string) {
  question = text
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole("combobox")
  await user.type(await screen.findByRole("textbox"), text + "{Enter}")
  return user
}

test("生成中页面被回收，重新打开后仍显示已收到的内容和重试", async () => {
  const chat = controlledChat()
  const { accountId } = await login()
  await ask("讲一个长故事")
  await waitFor(() => expect(chat.started).toHaveBeenCalled())
  chat.text("从前有座山，")
  await screen.findByText("从前有座山，", { exact: false })
  // 系统回收前触发隐藏，之后连接再也没有结束。
  document.dispatchEvent(new Event("visibilitychange"))
  await waitFor(async () => expect(JSON.stringify(await stored(accountId))).toContain("从前有座山"), { timeout: 8000 })
  // 页面被回收时不会再执行任何代码。卸载会触发运行时收尾写入，之后还原为回收前磁盘上的内容。
  const key = (await messagesKey(accountId))!
  const draftKey = key.replace(":messages:", ":reply-draft:")
  const [snapshot, draft] = [await get(key), await get(draftKey)]
  expect(draft).toBeDefined()
  cleanup()
  // 收尾写入把状态记为已取消并删除存档。等它完成再还原，否则会覆盖还原的内容。
  await waitFor(async () => {
    expect((await stored(accountId)).messages[1].message.status.reason).toBe("cancelled")
    expect(await get(draftKey)).toBeUndefined()
  }, { timeout: 8000 })
  await set(key, snapshot)
  await set(draftKey, draft)

  await authStore.bootstrap()
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole("button", { name: "显示侧栏" }))
  await user.click(await screen.findByText("讲一个长故事"))
  expect(await screen.findByText("从前有座山，", { exact: false }, { timeout: 8000 })).toBeDefined()
  expect(await screen.findByText("回复未完成，已保留收到的内容。", { exact: false })).toBeDefined()
  expect(screen.getByRole("button", { name: "重试" })).toBeDefined()
}, 20_000)

test("中途存档后正常完成，记录只有一条完整回答", async () => {
  const chat = controlledChat()
  const { accountId } = await login()
  await ask("先存档再完成")
  await waitFor(() => expect(chat.started).toHaveBeenCalled())
  chat.text("前半，")
  await screen.findByText("前半，", { exact: false })
  window.dispatchEvent(new Event("pagehide"))
  await waitFor(async () => expect(JSON.stringify(await stored(accountId))).toContain("前半"), { timeout: 8000 })
  chat.text("后半。")
  chat.finish()
  await screen.findByText("前半，后半。")
  await waitFor(async () => {
    const repo = await stored(accountId)
    expect(repo.messages).toHaveLength(2)
    expect(repo.messages[1].message.status.type).toBe("complete")
    expect(repo.messages[1].message.content).toEqual([{ type: "text", text: "前半，后半。" }])
    expect(repo.headId).toBe(repo.messages[1].message.id)
    // 最终结果写入后存档已删除。
    expect(await get((await messagesKey(accountId))!.replace(":messages:", ":reply-draft:"))).toBeUndefined()
  }, { timeout: 8000 })
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull()
}, 20_000)

test("连接中途断开时保留已收到的内容，记录不重复", async () => {
  const chat = controlledChat()
  const { accountId } = await login()
  await ask("中途断开")
  await waitFor(() => expect(chat.started).toHaveBeenCalled())
  chat.text("收到的部分")
  await screen.findByText("收到的部分", { exact: false })
  chat.drop()
  await screen.findByRole("button", { name: "重试" }, { timeout: 8000 })
  expect(screen.getByText("收到的部分", { exact: false })).toBeDefined()
  await waitFor(async () => {
    const repo = await stored(accountId)
    expect(repo.messages).toHaveLength(2)
    expect(repo.messages[1].message.status).toMatchObject({ type: "incomplete", reason: "error" })
    expect(JSON.stringify(repo.messages[1].message.content)).toContain("收到的部分")
  }, { timeout: 8000 })
}, 20_000)
