import { expect, test } from "vitest"
import { applyPlan, citedReport } from "./plan"
import { initialState } from "./state"
import { collectTask, mockTurns, taskInput } from "@/test/tasks"

test.each(["low", "medium", "high", "xhigh", "ultra"])("按实际请求强度 %s 提示分工权限", async effort => {
  const input = await taskInput("responses", { effort })
  const bodies = mockTurns("responses", "已核对")
  await collectTask(input)
  const prompt = JSON.parse(bodies[0]).input[0].content
  expect(prompt.includes("可以在有利时主动分派独立子任务")).toBe(effort === "ultra")
  expect(prompt.includes("只有用户明确要求时才分派子任务")).toBe(effort !== "ultra")
})

test("关闭分工时 Ultra 不提供分工工具和提示", async () => {
  const input = await taskInput("chat", { effort: "ultra" })
  localStorage.setItem("new-api-chat:" + input.session.accountId + ":feature:agents", "off")
  const bodies = mockTurns("chat", "已核对")
  await collectTask(input)
  expect(bodies[0]).not.toMatch(/spawn_agent|主动分派|明确要求时才分派/)
})

test("研究计划不能删去已完成章节、转借结果或使用无来源分工", async () => {
  const state = initialState({ ...await taskInput(), preset: "research" })
  const chapter = { id: "a", title: "气象", status: "completed", resultCallId: "worker" }
  state.calls.push({ id: "worker", name: "spawn_agent", phase: "completed", started: 1 })
  state.agents.push({ id: "A1", callId: "worker", task: "气象", phase: "completed", created: 1, sources: [],
    inputs: [], sourceIds: [], calls: [], answer: "结论" })
  expect(applyPlan(state, { steps: [chapter] }).ok).toBe(false)
  state.agents[0].sources.push({ title: "出处", url: "https://example.test/" })
  expect(applyPlan(state, { steps: [chapter] }).ok).toBe(true)
  for (const change of [{ id: "b", title: "统计" }, { title: "统计" }, { status: "pending", resultCallId: "" }]) {
    expect(applyPlan(state, { steps: [{ ...chapter, ...change }] }).ok).toBe(false)
  }
  expect(state.steps).toEqual([{ id: "a", title: "气象", phase: "completed", resultCallId: "worker" }])
})

test("正文有序列表中的普通链接不能当成句尾编号的来源", () => {
  const source = "https://example.test/facts"
  const body = "1. 见[普通网页](https://elsewhere.test/)的分析 [1]"
  expect(citedReport(body + "\n[1] " + source, new Set([source]))).toBe(true)
  expect(citedReport("结论 [1]\n1. 见" + source + " 说明 [1]", new Set([source]))).toBe(false)
})
