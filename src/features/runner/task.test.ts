import { expect, test, vi } from "vitest"
import { readTask } from "@/features/export/task-record"
import { interruptedContent } from "@/runtime/tasks/checkpoint"
import { Task } from "@/runtime/tasks/engine"
import { resumable, scopeOf } from "@/runtime/tasks/recovery"
import { initialState, type TaskState } from "@/runtime/tasks/state"
import { call, collectTask, mockTurns, spawn, taskInput, wait } from "@/test/tasks"
import { readResult } from "./result"
import * as runner from "./run"

const args = { language: "python", code: "print(6 * 7)" }
const command = call("run_code", "run", args)
const result = { stdout: "42\n", stderr: "", exitCode: 0, ms: 12, truncated: false }

test.each(["responses", "chat"] as const)("%s 完整传回两路各 64 KiB 及非零退出码，备份只保留只读结果", async protocol => {
  const input = await taskInput(protocol)
  const output = { ...result, stdout: 'a"'.repeat(32768), stderr: "🌱".repeat(16384), exitCode: 7, truncated: true }
  const run = vi.spyOn(runner, "run").mockResolvedValue(output)
  const requests = mockTurns(protocol, [command], "退出码非零")
  const { state, error } = await collectTask(input)
  expect(error).toBeUndefined()
  expect(requests).toHaveLength(2)
  const next = JSON.parse(requests[1])
  const tools = next.input ?? next.messages
  const raw = tools.find((m: {role?: string; type?: string}) => m.role === "tool" || m.type === "function_call_output")
  const envelope = JSON.parse(raw.output ?? raw.content)
  expect(envelope).toMatchObject({ ok: false, call_id: "run" })
  expect(JSON.parse(envelope.output)).toEqual({ language: args.language, ...output })
  expect(state.calls[0]).toMatchObject({ phase: "failed", output: envelope.output })
  const backup = readTask(state)
  const restored = backup[0].type === "data" ? backup[0].data as TaskState : state
  expect(restored.readOnly).toBe(true)
  expect(resumable(restored)).toBe(false)
  expect(readResult(restored.calls[0].output!)).toMatchObject(output)
  expect(JSON.stringify(backup)).not.toContain(args.code)
  expect(run).toHaveBeenCalledTimes(1)
})

test("无效参数和含密钥的工具调用不得运行，状态不保留敏感代码", async () => {
  const input = await taskInput()
  const requests = mockTurns("responses", [
    call("run_code", "a", { ...args, language: "shell" }),
    call("run_code", "b", { ...args, path: "etc" }),
    call("run_code", "c", { ...args, code: "  " }),
    call("run_code", "d", { ...args, code: 'print("sk-task-fixture")' }),
  ], "未运行")
  const { state } = await collectTask(input)
  expect(requests).toHaveLength(2)
  expect(state.calls.map(c => c.phase)).toEqual(["failed", "failed", "failed", "failed"])
  expect(state.calls[3].output).toBe("代码包含凭据，未运行。")
  expect(JSON.stringify(state)).not.toContain(input.session.apiKey)
})

test("只读审查、局部修改和子任务不声明执行权限，也不接受未声明的调用", async () => {
  const run = vi.spyOn(runner, "run")
  for (const scope of [{ reviewDiff: true }, { revision: { start: 0, end: 1, text: "甲" } }]) {
    const input = { ...await taskInput(), ...scope }
    const requests = mockTurns("responses", [command])
    const result = await collectTask(input)
    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toContain("run_code")
    expect(result.error).toMatchObject({ message: "模型请求了未启用的工具，已停止。" })
  }
  const input = await taskInput()
  const requests = mockTurns("responses", [spawn("只读检查"), wait()], [command], "分工未完成")
  const { state } = await collectTask(input)
  expect(requests).toHaveLength(3)
  expect(requests[1]).not.toContain("run_code")
  expect(state.agents[0].phase).toBe("failed")
  expect(run).not.toHaveBeenCalled()
})

test("拒绝运行后同批命令被禁止，下一轮移除工具声明", async () => {
  const input = await taskInput()
  const run = vi.spyOn(runner, "run")
  const ask = call("request_user_input", "ask", { scope: "run_code", question: "运行示例吗？" })
  const requests = mockTurns("responses", [ask, command], "未运行")
  const task = new Task(input, () => {})
  const pending = task.run()
  await vi.waitFor(() => expect(task.state.question?.id).toBe("ask"))
  expect(task.interaction.answer("ask", false)).toBe(true)
  await pending
  expect(run).not.toHaveBeenCalled()
  expect(task.state.calls[1].output).toBe("用户已禁止该操作，未执行。")
  expect(JSON.parse(requests[1]).tools).not.toContainEqual(expect.objectContaining({ name: "run_code" }))
})

test("断流后恢复复用相同成功结果，重复编号不重跑；执行中断未核对时禁用", async () => {
  const input = await taskInput()
  const run = vi.spyOn(runner, "run").mockResolvedValue(result)
  mockTurns("responses", [command], [command], new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }),
    [call("run_code", "again", args)], "已核实")
  const prev = await collectTask(input)
  expect(prev.state.phase).toBe("interrupted")
  const next = await collectTask({ ...input, messageId: "new", recovery: { ...prev, release() {} } })
  expect(next.state.calls[1].reusedFrom).toBe("run")
  expect(run).toHaveBeenCalledTimes(1)

  const state = initialState(input)
  state.scope = await scopeOf(input)
  state.calls.push({ id: "loop", name: "run_code", phase: "running", started: Date.now() })
  const content = interruptedContent([], state)
  const saved = content[0].type === "data" ? content[0].data as TaskState : state
  expect(saved.uncertain).toEqual(["run_code"])
  const bodies = mockTurns("responses", "请核对")
  await collectTask({ ...input, messageId: "another", recovery: { state: saved, content, release() {} } })
  expect(JSON.parse(bodies[0]).tools).not.toContainEqual(expect.objectContaining({ name: "run_code" }))
  expect(run).toHaveBeenCalledTimes(1)
})

test("恢复后缩小到本次附件，新编号相同参数不得带回旧结果", async () => {
  const input = await taskInput()
  input.project = { id: "study", name: "研究", instructions: "项目规则", files: [{ name: "数据.txt", text: "项目记录" }] }
  const run = vi.spyOn(runner, "run").mockResolvedValueOnce({ ...result, stdout: "旧资料结果" }).mockResolvedValue(result)
  mockTurns("responses", [command], "完成")
  const prev = await collectTask(input)
  const state = { ...prev.state, phase: "interrupted" as const, denied: ["project"] }
  const requests = mockTurns("responses", [call("run_code", "again", args)], "新答复")
  const next = await collectTask({ ...input, messageId: "new", recovery: { ...prev, state, release() {} } })
  expect(requests).toHaveLength(2)
  expect(requests.join("")).not.toContain("旧资料结果")
  expect(next.state.calls.at(-1)?.reusedFrom).toBeUndefined()
  expect(run).toHaveBeenCalledTimes(2)
})

test("恢复请求里同批拒绝后，旧编号和新编号均不再复用旧输出", async () => {
  const input = await taskInput()
  const run = vi.spyOn(runner, "run").mockResolvedValue(result)
  mockTurns("responses", [command], "完成")
  const prev = await collectTask(input)
  const state = { ...prev.state, phase: "interrupted" as const }
  const ask = call("request_user_input", "ask", { scope: "run_code", question: "运行示例吗？" })
  const requests = mockTurns("responses", [ask, command, call("run_code", "different", args)], "未运行")
  const task = new Task({ ...input, messageId: "new", recovery: { ...prev, state, release() {} } }, () => {})
  const pending = task.run()
  await vi.waitFor(() => expect(task.state.question?.id).toBe("ask"))
  task.interaction.answer("ask", false)
  await pending
  const outputs = JSON.parse(requests[1]).input.filter((item: { type: string }) => item.type === "function_call_output")
  expect(outputs.slice(-2).map((item: { output: string }) => JSON.parse(item.output).ok)).toEqual([false, false])
  expect(run).toHaveBeenCalledTimes(1)
})

test("编程目录无可修改文件时，请求提出修改的询问按声明直接拒绝", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  input.folder = { files: [], skipped: [], instructions: "核对", name: "空目录" }
  const requests = mockTurns("responses", [call("request_user_input", "ask", { scope: "propose_change", question: "允许修改吗？" })], "只读分析")
  const task = new Task(input, () => {})
  const pending = task.run()
  await vi.waitFor(() => expect(task.state.phase === "input" || !!task.state.ended).toBe(true))
  if (task.state.phase === "input") task.stop()
  await pending
  expect(requests[0]).not.toContain("propose_change")
  expect(task.state.calls[0]).toMatchObject({ phase: "failed", output: "工具参数无效，请检查后再试。" })
})

test.each(["chat", "responses"] as const)("%s 先只用附件，下一轮的首次运行结果如实回传", async protocol => {
  const input = await taskInput(protocol)
  vi.spyOn(runner, "run").mockResolvedValue(result)
  const ask = call("request_user_input", "scope", { scope: "question", question: "核对范围？" })
  const requests = mockTurns(protocol, [ask], [command], "据此答复")
  const task = new Task(input, () => {})
  const pending = task.run()
  await vi.waitFor(() => expect(task.state.question?.id).toBe("scope"))
  task.interaction.answer("scope", true, "只采用附件")
  await pending
  expect(requests).toHaveLength(3)
  const next = JSON.parse(requests[2])
  const last = (next.input ?? next.messages).at(-1)
  const envelope = JSON.parse(last.output ?? last.content)
  expect(envelope).toMatchObject({ call_id: "run", ok: true })
  expect(JSON.parse(envelope.output)).toEqual({ language: args.language, ...result })
})

test.each(["chat", "responses"] as const)("%s 恢复后同批询问改为只用附件，紧接的新编号也不复用先前结果", async protocol => {
  const input = await taskInput(protocol)
  input.project = { id: "p", name: "研究", instructions: "旧项目约定", files: [{ name: "原件", text: "已撤销的材料" }] }
  const run = vi.spyOn(runner, "run").mockResolvedValueOnce({ ...result, stdout: "旧结果" })
    .mockResolvedValue({ ...result, stdout: "新范围真实输出" })
  mockTurns(protocol, [command], "完成")
  const prev = await collectTask(input)
  const state = { ...prev.state, phase: "interrupted" as const }
  const ask = call("request_user_input", "scope", { scope: "question", question: "核对范围？" })
  const requests = mockTurns(protocol, [ask, call("run_code", "stale", { ...args, code: 'print("已撤销的材料")' })],
    [call("run_code", "new", args)], "仅按附件核对")
  const task = new Task({ ...input, messageId: "new", recovery: { ...prev, state, release() {} } }, () => {})
  const pending = task.run()
  await vi.waitFor(() => expect(task.state.question?.id).toBe("scope"))
  task.interaction.answer("scope", true, "只采用附件")
  await pending
  expect(run).toHaveBeenCalledTimes(2)
  expect(task.state.calls.at(-1)?.reusedFrom).toBeUndefined()
  expect(requests[1]).not.toContain("旧结果")
  expect(requests[1]).not.toMatch(/旧项目约定|已撤销的材料|核对范围|print\(6/)
  expect(requests[1]).toContain("只采用附件")
  expect(task.state.calls.find(c => c.id === "stale")?.phase).toBe("failed")
  const next = JSON.parse(requests[1])
  expect(JSON.stringify(next.input ?? next.messages)).not.toContain("stdout")
  expect(requests[2]).not.toMatch(/旧结果|旧项目约定|已撤销的材料/)
  expect(requests[2]).toContain("stdout")
  expect(requests[2]).toContain("新范围真实输出")
})
