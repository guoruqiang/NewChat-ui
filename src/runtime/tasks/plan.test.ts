import { expect, test } from "vitest"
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
