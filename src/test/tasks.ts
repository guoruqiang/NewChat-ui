import { vi } from "vitest"
import type { ChatModelRunResult } from "@assistant-ui/react"
import type { ChatRequest } from "@/lib/types"
import { runTask } from "@/runtime/tasks/engine"
import type { TaskInput, TaskState } from "@/runtime/tasks/state"
import { login } from "./chat"

export type Protocol = "chat" | "responses"

export async function taskInput(protocol: Protocol = "responses", extra?: Partial<ChatRequest>): Promise<TaskInput> {
  const session = await login("sk-task-fixture")
  const signal = new AbortController().signal
  const request: ChatRequest = {
    model: "test", protocol, signal, enabledTools: ["calculate", "count_text", "web_search"], effort: "high",
    messages: [{ role: "user", content: "请核实" }], ...extra,
  }
  return {
    request, session, mode: "work", messageId: "answer", threadId: "thread", temporary: false,
    messages: [{ role: "user", id: "question", createdAt: new Date(), content: [{ type: "text", text: "请核实" }],
      attachments: [], metadata: { custom: {} } }],
  }
}

export function call(name: string, id: string, args: object = {}) {
  return { type: "function_call", name, call_id: id, arguments: JSON.stringify(args) }
}

export const add = call("calculate", "a", { a: 1, b: 2, operation: "add" })

export function turn(protocol: Protocol, result: ReturnType<typeof call>[] | string) {
  if (protocol === "responses") {
    return Response.json({ output: typeof result === "string" ? [{ type: "message", content: [{ type: "output_text", text: result }] }] : result })
  }
  return Response.json({ choices: [typeof result === "string" ? { message: { content: result }, finish_reason: "stop" }
    : { finish_reason: "tool_calls", message: {
      tool_calls: result.map(c => ({ id: c.call_id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    } }] })
}

export function mockTurns(protocol: Protocol, ...results: (Parameters<typeof turn>[1] | Response)[]) {
  const bodies: string[] = []
  vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
    bodies.push(String(init.body))
    const next = results.shift()
    if (!next) throw new Error("意外模型调用")
    return next instanceof Response ? next : turn(protocol, next)
  }))
  return bodies
}

export function taskData(result: ChatModelRunResult) {
  const part = result.content?.find(p => p.type === "data" && p.name === "task")
  if (part?.type !== "data") throw new Error("没有任务状态")
  return part.data as TaskState
}

export async function collectTask(input: TaskInput, onUpdate?: (state: TaskState) => void) {
  let last: ChatModelRunResult = {}
  let error: unknown
  try {
    for await (const update of runTask(input)) {
      last = update
      onUpdate?.(taskData(update))
    }
  } catch (cause) { error = cause }
  return { state: taskData(last), content: last.content!, error }
}


export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { resolve, reject, promise }
}

export const spawn = (name: string, sources: string[] = [], web = false) =>
  call("spawn_agent", "spawn-" + name, { task: name, source_ids: sources, web })
export const wait = (ids: string[] = [], ms = 30000) => call("wait_agent", "wait", { agent_ids: ids, timeout_ms: ms })
