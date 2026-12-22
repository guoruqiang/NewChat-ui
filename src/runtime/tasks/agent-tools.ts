import type { ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { partFor, type Agent, type Invocation } from "./state"

const str = { type: "string" }
const ids = { type: "array", items: str }
// 不写 strict 时，部分服务按严格模式把可选参数也当作必填，模型会编造空编号。各工具自行校验参数。
export function defineTool(name: string, description: string, properties: Record<string, object>, required = Object.keys(properties)) {
  return { name, description, strict: false, parameters: { type: "object", additionalProperties: false, required, properties } }
}

export const agentTools = [
  defineTool("spawn_agent", "将一项独立的只读分析交给子智能体，立即返回 agent_id。task 写明要求，source_ids 仅列必要的 F 编号，联网需显式指定 web。不能委派写入。", {
    task: str, source_ids: ids, web: { type: "boolean" },
  }, ["task"]),
  defineTool("send_input", "为仍在执行或排队的子智能体补充说明。", { agent_id: str, input: str }),
  defineTool("wait_agent", "等待指定的子智能体，agent_ids 为空表示全部。返回到时已完成的结果，未完成可再次等待。失败、取消、超时的内容不得作为事实。", {
    agent_ids: ids, timeout_ms: { type: "integer", minimum: 1, maximum: 60000 },
  }, ["agent_ids"]),
  defineTool("close_agent", "停止指定子智能体及其正在进行的请求。", { agent_id: str }),
]

export const delegation = "可用 spawn_agent 分派独立的读取和分析，一次发出多项分工。用 wait_agent 取得结果，核对证据、来源、数字冲突和缺失项后亲自汇总，失败信息不能当作事实。"

function transcript(agent: Agent): ThreadMessage[] {
  const content: ThreadAssistantMessagePart[] = agent.calls.map(partFor)
  if (agent.answer) content.push({ type: "text", text: agent.answer })
  for (const link of agent.sources) content.push({ type: "source", sourceType: "url", id: link.url, ...link })
  const inputs: ThreadMessage[] = [agent.task, ...agent.inputs].map((text, i) => ({
    id: agent.id + "-" + i, role: "user", createdAt: new Date(agent.created),
    content: [{ type: "text", text }], metadata: { custom: {} }, attachments: [],
  }))
  return [...inputs, {
    id: agent.id + "-reply", role: "assistant", createdAt: new Date(agent.started ?? agent.created), content,
    status: !agent.ended ? { type: "running" } : agent.phase === "completed" ? { type: "complete", reason: "stop" }
      : { type: "incomplete", reason: agent.phase === "cancelled" ? "cancelled" : "error", error: agent.error },
    metadata: { unstable_state: null, unstable_annotations: [], unstable_data: [], steps: [], custom: {} },
  }]
}

export function taskCallPart(call: Invocation, agents: Agent[]): ThreadAssistantMessagePart {
  const agent = agents.find(a => a.callId === call.id)
  if (!agent) return partFor(call)
  const args = { description: agent.task, agent: agent.id }
  return {
    type: "tool-call", toolName: call.name, toolCallId: call.id, args, argsText: JSON.stringify(args),
    messages: transcript(agent), result: agent.ended ? agent.error ?? agent.answer : undefined,
    isError: !!agent.error, timing: { startedAt: agent.started ?? agent.created, completedAt: agent.ended },
  }
}
