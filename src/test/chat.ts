import { vi } from "vitest"
import { authStore } from "@/features/auth/auth-store"
import { site } from "@/config/site"
import type { ChatRequest } from "@/lib/types"

export async function login(key = "sk-test") {
  history.replaceState(null, "", `/#key=${key}&url=${encodeURIComponent(site.apiBase)}`)
  const session = await authStore.bootstrap()
  if (!session) throw new Error("模拟登录失败")
  return session
}

export function sse(chunks: object[]) {
  const enc = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      controller.enqueue(enc.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
}

export function mockChat(reply = "你好，世界") {
  const chats: { url: string; headers: Headers; body: { model: string; input: ChatRequest["messages"]; stream: boolean } }[] = []
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url === site.apiBase + "/v1/models") {
      const data = [site.defaultModel, "deepseek-chat"].map((id) => ({
        id, owned_by: "测试", supported_endpoint_types: ["openai"],
      }))
      return Response.json({ data })
    }
    if (url === site.apiBase + "/api/usage/token/") return Response.json({ data: {} })
    if (url !== site.apiBase + "/v1/responses") throw new Error("请求地址不符")
    chats.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    return new Response(sse([
      { type: "response.reasoning_summary_text.delta", delta: "先想一下" },
      { type: "response.output_text.delta", delta: reply.slice(0, 3) },
      { type: "response.output_text.delta", delta: reply.slice(3) },
      { type: "response.completed" },
    ]), { headers: { "Content-Type": "text/event-stream" } })
  }))
  return chats
}
