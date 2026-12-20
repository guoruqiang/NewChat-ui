import { expect, test, vi } from "vitest"
import { call, deferred, mockTurns, taskInput, turn } from "@/test/tasks"
import { Task } from "./engine"

const search = call("web_run", "search", { search_query: [{ q: "价格" }] })
const ask = call("request_user_input", "ask", { scope: "web_search", question: "允许联网吗？" })

for (const protocol of ["chat", "responses"] as const) {
  test(protocol + " 拒绝后同批搜索不执行，重复决定无效，后续请求移除联网声明", async () => {
    const input = await taskInput(protocol)
    const requests = mockTurns(protocol, [ask, search], "采用已有内容")
    const task = new Task(input, () => {})
    const run = task.run()
    await vi.waitFor(() => expect(task.state.phase).toBe("input"))
    expect(requests).toHaveLength(1)
    expect(task.interaction.answer("wrong", true)).toBe(false)
    expect(task.interaction.answer("ask", false)).toBe(true)
    expect(task.interaction.answer("ask", true)).toBe(false)
    await run
    expect(task.state.calls.every(c => c.phase === "failed")).toBe(true)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toContain("用户已禁止该操作，未执行。")
    expect(JSON.stringify(JSON.parse(requests[1]).tools)).not.toContain("web_run")
  })

  test(protocol + " 明确确认仅执行一次，停止等待不会默认批准", async () => {
    for (const stop of [false, true]) {
      const input = await taskInput(protocol)
      const requests = mockTurns(protocol, [ask, search], Response.json({ output: "价格 8 元" }), "收到")
      const task = new Task(input, () => {})
      const run = task.run()
      await vi.waitFor(() => expect(task.state.question?.id).toBe("ask"))
      if (stop) task.stop()
      else expect(task.interaction.answer("ask", true, "同意")).toBe(true)
      expect(task.interaction.answer("ask", true, "重复确认")).toBe(false)
      await run
      expect(requests).toHaveLength(stop ? 1 : 3)
      if (stop) expect(task.state.phase).toBe("cancelled")
      else {
        expect(JSON.parse(requests[1]).commands).toEqual({ search_query: [{ q: "价格" }] })
        expect(requests[2]).toContain("同意")
      }
      expect(task.state.question).toBeUndefined()
      expect(task.state.calls.every(c => c.output !== undefined)).toBe(true)
    }
  })

  test(protocol + " 暂停时接收部分返回但不派发，补充后恢复只生效一次", async () => {
    const input = await taskInput(protocol)
    const started = deferred()
    const waiting = deferred<Response>()
    const bodies: string[] = []
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => {
      bodies.push(String(init.body))
      started.resolve()
      return bodies.length === 1 ? waiting.promise : Promise.resolve(turn(protocol, "已核对附件"))
    }))
    const task = new Task(input, () => {})
    const run = task.run()
    await started.promise
    task.interaction.pause()
    task.interaction.pause()
    expect(task.state.inFlight).toBe(1)
    waiting.resolve(turn(protocol, [search]))
    await vi.waitFor(() => expect(task.state.inFlight).toBe(0))
    expect(task.interaction.supplement("只采用附件，不再联网")).toBe(true)
    expect(bodies).toHaveLength(1)
    task.interaction.resume()
    task.interaction.resume()
    await run
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toContain("只采用附件，不再联网")
    expect(task.state.calls[0].phase).toBe("failed")
    expect(task.interaction.supplement("迟到")).toBe(false)
  })
}

test("普通询问必须提供答复，选项、自由回答和拒绝只接受一次", async () => {
  const input = await taskInput()
  const prompt = call("request_user_input", "scope", { scope: "question", question: "选材范围", options: ["仅附件", "包含资料"] })
  const requests = mockTurns("responses", [prompt], "汇总")
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(task.state.question?.id).toBe("scope"))
  expect(task.interaction.answer("scope", true)).toBe(false)
  expect(task.interaction.answer("scope", true, "仅附件")).toBe(true)
  expect(task.interaction.answer("scope", false)).toBe(false)
  await run
  expect(requests).toHaveLength(2)
  expect(requests[1]).toContain("仅附件")
})
