import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import { loadArtifact } from "@/features/artifacts/store"
import { versionOf } from "@/features/artifacts/types"
import { ApiError } from "@/lib/types"
import { citedReport, updatePlan } from "./plan"
import type { Phase, TaskState } from "./state"

/** 模型给出最终答复后核对任务是否真的做完。在线结束和取回后合并共用。缺少必需的成果时抛出原因。 */
export async function checkResult(state: TaskState, answer: string, parts: readonly ThreadAssistantMessagePart[]): Promise<Phase> {
  if (state.preset === "research") {
    const report = state.artifacts?.findLast(file => file.kind === "markdown")
    if (!report) throw new ApiError("server", "深度研究未生成 Markdown 报告。")
    if (!state.steps.length) throw new ApiError("server", "深度研究缺少章节计划。")
    const sources = new Set(parts.flatMap(p => p.type === "source" && p.sourceType === "url" ? [p.url] : []))
    for (const agent of state.agents) if (agent.phase === "completed")
      for (const source of agent.sources) sources.add(source.url)
    if (!sources.size) throw new ApiError("server", "深度研究未取得可核实的检索来源。")
    const version = versionOf(await loadArtifact(state, report.id), report.version)
    if (!citedReport(version.text, sources)) throw new ApiError("server", "研究报告缺少与检索来源对应的编号引用。")
  }
  if (state.partial && !state.artifacts?.length) throw new ApiError("server", "本次修改未生成新版本。")
  if (!answer.trim() && !parts.some(part => part.type === "image")) throw new ApiError("server", "模型未返回可显示的内容，请重试。")
  return state.steps.some(s => s.phase !== "completed") ||
    state.preset === "research" && state.calls.findLast(c => c.name === updatePlan.name)?.phase === "failed" ||
    state.calls.findLast(c => c.name === "write_file" || c.name === "propose_change")?.phase === "failed" ? "failed" : "completed"
}
