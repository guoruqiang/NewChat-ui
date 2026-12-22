import { expect, test } from "vitest"
import { login } from "@/test/chat"
import { getModelInfo } from "@/config/models"
import { modelEffort, modelEfforts, runMode, savedEffort } from "./chat-options"

test("旧偏好只在读取时按轻度处理，Ultra 需逐模型启用", () => {
  localStorage.setItem("effort", "auto")
  expect(savedEffort("effort")).toBe("low")
  expect(localStorage.getItem("effort")).toBe("auto")
  const model = getModelInfo("test")
  expect(modelEfforts(model).map(e => e.name)).toEqual(["轻度", "中", "高", "极高"])
  expect(modelEffort(model, "ultra")?.id).toBe("low")
  expect(modelEfforts({ ...model, reasoning: false })).toEqual([])
  expect(modelEfforts({ ...model, reasoningEfforts: ["ultra"] })).toEqual([{ id: "ultra", name: "Ultra" }])
  expect(modelEffort({ ...model, reasoningEfforts: ["ultra"] }, "low")).toBeUndefined()
})

test("五档按轮决定模式，显式编程优先，关闭合并恢复手动，工作可单独关闭", async () => {
  const session = await login()
  const prefix = "new-api-chat:" + session.accountId + ":feature:"
  const levels = ["low", "medium", "high", "xhigh", "ultra"]
  expect(levels.map(e => runMode(undefined, e))).toEqual([undefined, "work", "work", "work", "work"])
  expect(levels.every(e => runMode("code", e) === "code")).toBe(true)
  expect(runMode("work", "low")).toBe("work")
  const model = getModelInfo("test")
  expect(runMode("work", "", { ...model, reasoningEfforts: ["medium", "high"] })).toBe("work")
  expect(runMode(undefined, "", { ...model, reasoningEfforts: ["ultra"] })).toBeUndefined()
  expect(runMode("work", "", { ...model, reasoning: false })).toBeUndefined()
  expect(runMode("work", "", { ...model, tools: false })).toBeUndefined()
  localStorage.setItem(prefix + "work", "off")
  expect(runMode(undefined, "ultra")).toBeUndefined()
  expect(runMode("work", "medium")).toBeUndefined()
  localStorage.removeItem(prefix + "work")
  localStorage.setItem(prefix + "unified", "off")
  expect(levels.every(e => runMode(undefined, e) === undefined)).toBe(true)
  expect(runMode("work", "low")).toBe("work")
})
