import { expect, test, vi } from "vitest"
import { call, collectTask, deferred, mockTurns, spawn, taskInput, turn, wait } from "@/test/tasks"
import { Task } from "./engine"
import { limits } from "./state"

function mockRouter(handler: (who: string, raw: string, signal: AbortSignal) => Promise<Response> | Response) {
  const bodies: string[] = []
  vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
    const raw = String(init.body)
    bodies.push(raw)
    const body = JSON.parse(raw)
    const input = body.input ?? body.messages
    const who = input[0].content.includes("只读子智能体") ? input[1].content : "主"
    return handler(who, raw, init.signal!)
  }))
  return bodies
}

for (const protocol of ["responses", "chat"] as const) {
  test(protocol + " 阻塞两路证明同时在途，反序返回，编号去重，资料按任务分配", async () => {
    const input = await taskInput(protocol)
    input.project = { id: "p", name: "项目", instructions: "只给主模型", files: [
      { name: "甲", text: "材料甲" }, { name: "乙", text: "材料乙" }, { name: "丙", text: "不应访问" },
    ] }
    const both = deferred()
    const left = deferred<Response>()
    const right = deferred<Response>()
    const readyRight = deferred()
    const children: string[] = []
    let main = 0
    const a = spawn("整理", ["F1"])
    const bodies = mockRouter((who, raw) => {
      if (who === "主") {
        if (!main++) return turn(protocol, [a, spawn("核算", ["F2"]), a, wait()])
        return turn(protocol, "甲乙数据有差异")
      }
      children.push(raw)
      if (children.length === 2) both.resolve()
      return who === "整理" ? left.promise : right.promise
    })
    const run = collectTask(input, state => {
      if (state.agents[1]?.phase === "completed") readyRight.resolve()
    })
    await both.promise
    expect(main).toBe(1)
    expect(children).toHaveLength(2)
    const first = children.find(body => body.includes("整理"))!
    expect(first).toContain("材料甲")
    expect(first).not.toContain("材料乙")
    expect(children.find(body => body.includes("核算"))).toContain("材料乙")
    for (const raw of children) {
      expect(raw).not.toMatch(/只给主模型|不应访问|spawn_agent|generate_image|web_run|请核实/)
      expect(raw).toContain("high")
      expect(JSON.parse(raw)).toMatchObject({ model: "test", store: false })
    }
    right.resolve(turn(protocol, "数据乙"))
    await readyRight.promise
    expect(main).toBe(1)
    left.resolve(turn(protocol, "数据甲"))
    const result = await run
    expect(result.error).toBeUndefined()
    expect(result.state.agents.map(a => a.answer)).toEqual(["数据甲", "数据乙"])
    expect(result.state.requests).toBe(4)
    expect(bodies.at(-1)).toContain("数据甲")
    expect(bodies.at(-1)).toContain("数据乙")
    const parts = result.content.filter(p => p.type === "tool-call" && p.messages)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatchObject({ toolCallId: a.call_id, result: "数据甲",
      messages: [{ role: "user" }, { role: "assistant", status: { type: "complete" } }] })
  })

  test(protocol + " 子任务禁止递归、越权资料和未授权联网，失败不作为事实", async () => {
    const input = await taskInput(protocol)
    input.project = { id: "review", name: "待核对", instructions: "", review: true, files: [{ name: "甲", text: "私有文件" }] }
    let main = 0
    const bodies = mockRouter(who => {
      if (who === "主") return turn(protocol, !main++ ? [
        spawn("越权", ["F1"]), spawn("递归"), spawn("联网"), wait(),
      ] : "缺少数据")
      return turn(protocol, [who === "递归" ? spawn("嵌套") : call("web_run", "s")])
    })
    const { state } = await collectTask(input)
    expect(state.calls[0].phase).toBe("failed")
    expect(state.agents.map(a => a.phase)).toEqual(["failed", "failed"])
    expect(state.calls.at(-1)?.phase).toBe("failed")
    expect(bodies.at(-1)).not.toContain("summary\\\"")
    expect(bodies.join("")).not.toContain("私有文件")
    expect(bodies).toHaveLength(4)
  })
}

test("三路并发上限、累计八个，单独取消释放名额，全部停止后迟到结果无效", async () => {
  const input = await taskInput()
  const task = new Task(input, () => {})
  const running: string[] = []
  const pending = deferred<Response>()
  const first = deferred()
  const fourth = deferred()
  const signals: AbortSignal[] = []
  let main = 0
  mockRouter((who, _raw, signal) => {
    if (who === "主") return turn("responses", main++ === 0
      ? Array.from({ length: 8 }, (_, i) => spawn("分工" + i)) : [spawn("第九个"), wait()])
    running.push(who)
    signals.push(signal)
    if (running.length === 3) first.resolve()
    if (running.length === 4) fourth.resolve()
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason))
      void pending.promise.then(resolve)
    })
  })
  const run = task.run()
  await first.promise
  await vi.waitFor(() => expect(task.state.calls).toHaveLength(10))
  expect(task.state.agents).toHaveLength(8)
  expect(task.state.calls[8].phase).toBe("failed")
  expect(task.state.agents.filter(a => a.phase === "waiting")).toHaveLength(5)
  task.scheduler.close("A1")
  await fourth.promise
  expect(signals.map(s => s.aborted)).toEqual([true, false, false, false])
  expect(task.state.agents[0].phase).toBe("cancelled")
  task.stop()
  await run
  pending.resolve(turn("responses", "迟到内容"))
  await Promise.resolve()
  expect(task.state.phase).toBe("cancelled")
  expect(signals.every(s => s.aborted)).toBe(true)
  expect(running).toHaveLength(4)
  expect(main).toBe(2)
  expect(JSON.stringify(task.snapshot())).not.toContain("迟到内容")
  expect(task.state.agents.every(a => a.phase === "cancelled")).toBe(true)
})

test("等待超时返回已完成子集，单路请求超时不影响其他任务，失败原因可见", async () => {
  const input = await taskInput()
  let main = 0
  const paused = deferred()
  const started = deferred()
  const bodies = mockRouter((who, _raw, signal) => {
    if (who === "主") {
      if (!main++) return turn("responses", [spawn("正常"), spawn("长时间无数据"), wait([], 20)])
      if (main === 2) { paused.resolve(); return turn("responses", "提前总结") }
      return turn("responses", "说明缺失结果")
    }
    if (who === "正常") return turn("responses", "可信内容")
    started.resolve()
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  })
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  try {
    const completed = deferred()
    const run = collectTask(input, state => {
      if (state.agents[0]?.phase === "completed") completed.resolve()
    })
    await started.promise
    await completed.promise
    await vi.advanceTimersByTimeAsync(25)
    await paused.promise
    expect(bodies.at(-1)).toContain("可信内容")
    expect(bodies.at(-1)).toContain("running")
    await vi.advanceTimersByTimeAsync(limits.idleMs)
    const result = await run
    expect(result.state.agents.map(a => a.phase)).toEqual(["completed", "failed"])
    expect(result.state.agents[1].error).toContain("请求长时间没有数据")
    expect(bodies.at(-1)).toContain("请求长时间没有数据")
    expect(main).toBe(3)
  } finally { vi.useRealTimers() }
})

test("补充指令保留子上下文，停止工具只取消指定任务，汇总不引用失败片段", async () => {
  const input = await taskInput()
  let main = 0
  const both = deferred()
  const pending = deferred<Response>()
  let count = 0
  const bodies = mockRouter(async (who, raw, signal) => {
    if (who === "主") {
      if (!main++) return turn("responses", [spawn("研究"), spawn("停止")])
      if (main === 2) {
        await both.promise
        return turn("responses", [call("send_input", "more", { agent_id: "A1", input: "采用新范围" }),
          call("close_agent", "stop", { agent_id: "A2" }), wait()])
      }
      return turn("responses", "已处理")
    }
    if (++count === 2) both.resolve()
    if (who === "停止") return new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
      pending.resolve(turn("responses", "旧范围"))
      reject(signal.reason)
    }))
    return raw.includes("采用新范围") ? turn("responses", "新结果") : pending.promise
  })
  const { state } = await collectTask(input)
  expect(state.agents[0]).toMatchObject({ phase: "completed", inputs: ["采用新范围"], answer: "新结果" })
  expect(state.agents[1].phase).toBe("cancelled")
  expect(bodies.at(-1)).toContain("新结果")
  expect(bodies.at(-1)).not.toContain("旧范围")
})

test("禁用子智能体时不声明工具，也不接收未授权的分工", async () => {
  const input = await taskInput()
  localStorage.setItem("new-api-chat:" + input.session.accountId + ":feature:agents", "off")
  const requests = mockTurns("responses", [spawn("尝试")])
  const result = await collectTask(input)
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toContain("spawn_agent")
  expect(result.state.agents).toHaveLength(0)
  expect(result.error).toMatchObject({ kind: "server" })
})


test("主子任务共享 60 次额度，子任务最多八轮并给主任务预留汇总", async () => {
  const input = await taskInput()
  const turns = new Map<string, number>()
  const bodies = mockRouter((who, raw) => {
    const n = (turns.get(who) ?? 0) + 1
    turns.set(who, n)
    if (who === "主") return turn("responses", n === 1 ? Array.from({ length: 8 }, (_, i) => spawn("任务" + i)) :
      n === 2 ? [wait()] : "按已完成的证据汇总")
    return turn("responses", JSON.parse(raw).tools ? [call("count_text", "count" + n, { text: "字" })] : "小结")
  })
  const { state } = await collectTask(input)
  expect(state.requests).toBe(60)
  expect(bodies).toHaveLength(60)
  expect(Math.max(...turns.values())).toBe(8)
  expect(JSON.parse(bodies.at(-1)!)).not.toHaveProperty("tools")
  expect(bodies.at(-1)).toContain("汇总")
})

test("子任务搜索编号独立且不携带主任务历史，回传引用与证据", async () => {
  const input = await taskInput()
  const ids = new Set<string>()
  let main = 0
  const bodies: string[] = []
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const raw = String(init.body)
    const body = JSON.parse(raw)
    if (url.endsWith("/alpha/search")) {
      ids.add(body.id)
      expect(body).not.toHaveProperty("input")
      return Response.json({ output: "查得数据", results: [{ title: "公开记录", url: "https://example.test/data" }] })
    }
    bodies.push(raw)
    if (body.input[0].content.includes("只读子智能体")) return turn("responses", body.input.length === 2
      ? [call("web_run", "same", { search_query: [{ q: "报告" }] })] : "已检索")
    return turn("responses", main++ === 0 ? [spawn("调研一", [], true), spawn("调研二", [], true), wait()] : "已核对")
  }))
  const { state } = await collectTask(input)
  expect(ids.size).toBe(2)
  expect(state.agents.every(a => a.sources.length === 1)).toBe(true)
  expect(bodies.at(-1)).toContain("公开记录")
  expect(bodies.at(-1)).toContain("查得数据")
})
