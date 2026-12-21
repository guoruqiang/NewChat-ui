import { expect, test } from "vitest"
import type { ThreadMessage } from "@assistant-ui/react"
import { taskInput } from "@/test/tasks"
import { initialState, type Agent } from "@/runtime/tasks/state"
import { summarize } from "./use-thread-summary"

test("当前分支按时间分组子任务，去重主子来源和多版本成果，保留附件、任务归属", async () => {
  const input = await taskInput()
  const source = { url: "https://example.test/pub", title: "报告" }
  const file = { id: "f", name: "a.md", kind: "markdown" as const, version: 1 }
  const agent = { id: "a", callId: "c", task: "核对", inputs: [], sourceIds: [], answer: "", sources: [source], calls: [] }
  function answer(id: string, version: number, agents: Agent[]): ThreadMessage {
    const task = { ...initialState(input), id, agents, artifacts: [{ ...file, version }] }
    return { id, role: "assistant", createdAt: new Date(), status: { type: "complete", reason: "stop" },
      content: [{ type: "source", sourceType: "url", id: "ref", ...source }, { type: "data", name: "task", data: task }],
      metadata: { unstable_state: null, unstable_annotations: [], unstable_data: [], steps: [], custom: {} } }
  }
  const summary = summarize([{ id: "q", role: "user", content: [], createdAt: new Date(), metadata: { custom: {} },
    attachments: [{ id: "x", type: "document", name: "开题.txt", content: [], status: { type: "complete" } }] },
  answer("first", 1, [{ ...agent, phase: "completed", created: 1 }]),
  answer("next", 2, [
    { ...agent, phase: "failed", created: 2 }, { ...agent, phase: "running", created: 3 },
    { ...agent, phase: "input", created: 4 }, { ...agent, phase: "paused", created: 5 },
    { ...agent, phase: "waiting", created: 6 },
  ])])
  expect(summary.agents.active.map(a => a.phase)).toEqual(["waiting", "paused", "input", "running"])
  expect(summary.agents.done.map(a => a.messageId)).toEqual(["next", "first"])
  expect(summary.sources).toEqual([{ ...source, messageId: "first" }])
  expect(summary.artifacts).toEqual([{ ...file, version: 2 }])
  expect(summary.attachments).toEqual([{ id: "x", name: "开题.txt", messageId: "q" }])
})
