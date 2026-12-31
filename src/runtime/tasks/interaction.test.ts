import { expect, test, vi } from "vitest"
import { site } from "@/config/site"
import { add, call, deferred, mockTurns, spawn, taskInput, turn, wait } from "@/test/tasks"
import { createChatStorage } from "@/lib/storage"
import { Task } from "./engine"
import { contextHistory } from "../context"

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


for (const protocol of ["responses", "chat"] as const) {
  test(protocol + " 补充只采用附件后不再回放项目资料、旧工具结果和分工引用，恢复时也生效", async () => {
    const input = await taskInput(protocol)
    input.project = { id: "project", name: "专项", instructions: "项目约定甲", files: [{ name: "项目档案.txt", text: "来源甲数据" }] }
    input.messages = [{ role: "user", id: "question", createdAt: new Date(), metadata: { custom: {} },
      content: [{ type: "text", text: "比较现有资料" }],
      attachments: [{ id: "file", name: "采样表.txt", type: "document", contentType: "text/plain", status: { type: "complete" },
        content: [{ type: "text", text: "现场采样记录" }] }],
    }]
    input.request.messages = contextHistory(input.messages, { systemPrompt: "保持简洁" }, input.project)
    const read = (id: string) => call("read_file", id, { file_id: "F2", version: 1 })
    const bodies = mockTurns(protocol, [spawn("检查档案", ["F2"]), wait(["A1"]), read("old")], "旧分工结论",
      [call("request_user_input", "confirm", { scope: "question", question: "核对范围？" })],
      [read("after"), read("old"), wait(["A1"]), call("wait_agent", "recheck", { agent_ids: ["A1"] }), call("list_files", "list")], "已按附件汇总")
    const task = new Task(input, () => {})
    const run = task.run()
    await vi.waitFor(() => expect(task.state.phase).toBe("input"))
    expect(bodies[0]).toContain("来源甲数据")
    expect(bodies[2]).toContain("旧分工结论")
    expect(task.interaction.supplement("只采用附件，不再联网")).toBe(true)
    expect(task.interaction.answer("confirm", true, "本次采样数据")).toBe(true)
    await run
    expect(bodies).toHaveLength(5)
    for (const raw of bodies.slice(3)) {
      expect(raw).not.toMatch(/项目约定甲|项目档案|来源甲数据|旧分工结论|web_run/)
      expect(raw).toContain("保持简洁")
      expect(raw).toContain("现场采样记录")
      expect(raw).toContain("只采用附件，不再联网")
      expect(raw).toContain("本次采样数据")
    }
    expect(bodies[4]).toContain("资料范围已变化")
    expect(task.state.calls.filter(c => c.id === "old")).toHaveLength(1)
    expect(task.state.calls.find(c => c.id === "after")?.phase).toBe("failed")
    expect(task.state.calls.find(c => c.id === "recheck")?.phase).toBe("failed")
    const saved = { ...task.state, phase: "interrupted" as const }
    const again = mockTurns(protocol, "按附件继续")
    await new Task({ ...input, messageId: "new", recovery: { state: saved, content: [], release() {} } }, () => {}).run()
    expect(again[0]).toContain("现场采样记录")
    expect(again[0]).toContain("只采用附件，不再联网")
    expect(again[0]).not.toMatch(/项目约定甲|项目档案|来源甲数据|旧分工结论|web_run/)
  })

  test(protocol + " 在答复中要求只使用附件时同批搜索立即失效", async () => {
    const input = await taskInput(protocol)
    const query = call("request_user_input", "ask", { scope: "question", question: "用哪些资料？" })
    const requests = mockTurns(protocol, [query, search], "仅按附件整理")
    const task = new Task(input, () => {})
    const run = task.run()
    await vi.waitFor(() => expect(task.state.phase).toBe("input"))
    expect(task.interaction.answer("ask", true, protocol === "responses" ? "仅附件" : "Only use the attachments")).toBe(true)
    await run
    expect(requests).toHaveLength(2)
    expect(task.state.denied).toEqual(["project", "web_search"])
    expect(task.state.calls[1].phase).toBe("failed")
    expect(JSON.stringify(JSON.parse(requests[1]).tools)).not.toContain("web_run")
  })
}

// 按顺序返回模型回复。Promise 项在测试释放前保持在途，便于在请求之间补充或撤销。
function scripted(...replies: (Response | Promise<Response>)[]) {
  const bodies: string[] = []
  vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => {
    bodies.push(String(init.body))
    const next = replies.shift()
    if (!next) throw new Error("意外模型调用")
    return Promise.resolve(next)
  }))
  return bodies
}
const declared = (raw: string) => JSON.stringify(JSON.parse(raw).tools ?? [])

test.each(["responses", "chat"] as const)("%s 仅附件、解除、再次限定时保留原问题和设置，目录指令与授权同步", async protocol => {
  const input = await taskInput(protocol)
  input.mode = "code"
  input.temporary = true
  input.project = { id: "p", name: "示例", instructions: "项目约定甲", files: [{ name: "项目档案.txt", text: "项目数据" }] }
  input.folder = { name: "demo", instructions: "根目录指令甲", files: [{ name: "src/main.ts", text: "目录正文甲" }], skipped: [] }
  input.messages = [{ role: "user", id: "question", createdAt: new Date(), metadata: { custom: {} },
    content: [{ type: "text", text: "检查入口逻辑" }],
    attachments: [{ id: "a", name: "参考.txt", type: "document", status: { type: "complete" },
      content: [{ type: "text", text: "本轮附件甲" }] }],
  }]
  input.request.messages = contextHistory(input.messages, { systemPrompt: "简短回答" }, input.project)
  const read = (id: string) => call("read_file", id, { file_id: "F3", version: 1 })
  const first = deferred<Response>(), limited = deferred<Response>(), restored = deferred<Response>()
  const bodies = scripted(turn(protocol, [read("first")]), first.promise, limited.promise,
    turn(protocol, [read("restored")]), restored.promise, turn(protocol, "完成"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(2))
  expect(task.interaction.supplement("只用附件")).toBe(true)
  first.resolve(turn(protocol, [call("list_files", "restricted")]))
  await vi.waitFor(() => expect(bodies).toHaveLength(3))
  expect(task.interaction.lift()).toBe(true)
  limited.resolve(turn(protocol, [call("list_files", "again")]))
  await vi.waitFor(() => expect(bodies).toHaveLength(5))
  expect(task.interaction.supplement("只用附件")).toBe(true)
  restored.resolve(turn(protocol, [call("list_files", "restricted-again")]))
  await run
  expect(bodies).toHaveLength(6)
  for (const body of bodies) {
    expect(body).toContain("检查入口逻辑")
    expect(body).toContain("简短回答")
    expect(body).toContain("本轮附件甲")
  }
  for (const body of [bodies[1], bodies[4]]) expect(body).toContain("目录正文甲")
  for (const body of [bodies[0], bodies[3], bodies[4]]) {
    const request = JSON.parse(body)
    const system = (request.input ?? request.messages)[0].content
    expect(body).toContain("项目约定甲")
    expect(system).toContain("根目录指令甲")
    expect(system).toContain("propose_change")
    expect(declared(body)).toContain("propose_change")
  }
  for (const body of [bodies[2], bodies[5]]) {
    expect(body).toContain("只用附件")
    expect(body).not.toMatch(/项目约定甲|项目档案|项目数据|根目录指令甲|目录正文甲|src\/main.ts|propose_change|write_file/)
  }
})

const sealed = (data: string) => Response.json({ output: [{ type: "compaction", id: "cmp", encrypted_content: data }] })

test("压缩较早的步骤时保留项目资料，此后限定附件仍会清除项目内容和压缩结果", async () => {
  const input = await taskInput("responses", { model: site.defaultModel })
  input.temporary = true
  input.contextLimit = 3000
  input.project = { id: "p", name: "示例", instructions: "项目约定甲", files: [{ name: "项目档案.txt", text: "项目数据" }] }
  input.request.messages = contextHistory(input.messages, { systemPrompt: "简短回答" }, input.project)
  const pending = deferred<Response>()
  const bodies = scripted(turn("responses", [call("count_text", "long", { text: "乙".repeat(4000) })]),
    sealed("密文含项目"), pending.promise, turn("responses", "完成"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(3))
  for (const text of ["项目约定甲", "简短回答", "项目档案.txt", "请核实", "密文含项目"]) expect(bodies[2]).toContain(text)
  expect(bodies[2]).not.toContain("乙乙")
  expect(task.interaction.supplement("只用附件")).toBe(true)
  pending.resolve(turn("responses", [call("count_text", "next", { text: "一" })]))
  await run
  expect(task.state.phase).toBe("completed")
  expect(bodies[3]).toContain("请核实")
  expect(bodies[3]).toContain("简短回答")
  expect(bodies[3]).not.toMatch(/项目约定甲|项目档案|项目数据|密文含项目/)
})

test("限定附件后再压缩，附上的任务进度不含此前读到的项目内容和计划", async () => {
  const input = await taskInput("responses", { model: site.defaultModel })
  input.temporary = true
  input.contextLimit = 3000
  input.project = { id: "p", name: "示例", instructions: "", files: [{ name: "档案.txt", text: "项目数据" }] }
  const pending = deferred<Response>()
  const plan = (id: string, title: string) => call("update_plan", id, { steps: [{ id: "s", title, status: "in_progress" }] })
  const bodies = scripted(turn("responses", [plan("p1", "核对项目数据"), call("read_file", "old", { file_id: "F1" })]), pending.promise,
    turn("responses", [plan("p2", "核对附件"), call("count_text", "long", { text: "乙".repeat(4000) })]), sealed("限定后密文"), turn("responses", "完成"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(2))
  expect(bodies[1]).toContain("项目数据")
  expect(task.interaction.supplement("只用附件")).toBe(true)
  pending.resolve(turn("responses", [call("count_text", "next", { text: "一" })]))
  await run
  expect(bodies).toHaveLength(5)
  for (const text of ["限定后密文", "核对附件", "只用附件", "long"]) expect(bodies[4]).toContain(text)
  expect(bodies[3] + bodies[4]).not.toMatch(/项目数据/)
})

test("补充引用仅给模型参考，不按助手的原话禁用工具，长度上限包含引文", async () => {
  const task = new Task(await taskInput(), () => {})
  const quote = { messageId: "answer", text: "建议如下。不要联网。只用附件。" }
  expect(task.interaction.supplement("为什么？", quote)).toBe(true)
  expect(task.interaction.instructions()).toEqual(["> 建议如下。不要联网。只用附件。\n\n为什么？"])
  expect(task.state.denied).toEqual([])
  expect(task.interaction.supplement("问".repeat(3999), quote)).toBe(false)
  expect(task.interaction.supplement("不要联网。", quote)).toBe(true)
  expect(task.state.denied).toEqual(["web_search"])
})

test.each([
  "不仅附件，还要联网查最新数据", "你判断一下要不要联网搜索", "如果附件不够，可以联网补充", "附件里没有的，再搜索一下",
  "可以只用附件吗？", "不要联网吗？", "there is no web source in the attachment, please search",
  "Don't limit to attachments, search the web too.",
])("问句、条件句和相反说法「%s」只转交模型，不改变权限", async text => {
  const input = await taskInput()
  const hold = deferred<Response>()
  const bodies = scripted(hold.promise, turn("responses", "按要求处理"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(1))
  expect(task.interaction.supplement(text)).toBe(true)
  expect(task.state.denied).toEqual([])
  expect(task.state.limits ?? []).toEqual([])
  hold.resolve(turn("responses", [add]))
  await run
  expect(bodies[1]).toContain(JSON.stringify(text).slice(1, -1))
  expect(declared(bodies[1])).toContain("web_run")
})

test.each([
  ["只采用附件，不再联网", ["project", "web_search"]], ["后续只用附件。", ["project", "web_search"]],
  ["不要再联网了", ["web_search"]], ["Do not use the web.", ["web_search"]], ["Only use the attachments", ["project", "web_search"]],
])("明确的限定「%s」生效并可撤销", async (text, scopes) => {
  const input = await taskInput()
  const first = deferred<Response>()
  const second = deferred<Response>()
  const bodies = scripted(first.promise, second.promise, turn("responses", "已恢复联网"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(1))
  expect(task.interaction.supplement(text)).toBe(true)
  expect(task.state.denied).toEqual(scopes)
  expect(task.state.limits).toEqual(scopes)
  first.resolve(turn("responses", [call("calculate", "c1", { a: 1, b: 2, operation: "add" })]))
  await vi.waitFor(() => expect(bodies).toHaveLength(2))
  expect(declared(bodies[1])).not.toContain("web_run")
  expect(task.interaction.lift()).toBe(true)
  expect(task.interaction.lift()).toBe(false)
  expect(task.state.denied).toEqual([])
  expect(task.state.events.at(-1)?.kind).toBe("lift")
  second.resolve(turn("responses", [call("calculate", "c2", { a: 2, b: 3, operation: "add" })]))
  await run
  expect(bodies).toHaveLength(3)
  expect(bodies[2]).toContain("用户撤销了按补充内容识别的限定")
  expect(declared(bodies[2])).toContain("web_run")
})

test("确认卡上的明确拒绝不随撤销解除", async () => {
  const input = await taskInput()
  const hold = deferred<Response>()
  const bodies = scripted(turn("responses", [ask]), hold.promise, turn("responses", "收到"))
  const task = new Task(input, () => {})
  const run = task.run()
  await vi.waitFor(() => expect(task.state.phase).toBe("input"))
  expect(task.interaction.answer("ask", false)).toBe(true)
  await vi.waitFor(() => expect(bodies).toHaveLength(2))
  expect(task.interaction.supplement("不要再联网了")).toBe(true)
  expect(task.state.limits ?? []).toEqual([])
  expect(task.interaction.lift()).toBe(false)
  expect(task.state.denied).toEqual(["web_search"])
  hold.resolve(turn("responses", [call("calculate", "c", { a: 1, b: 1, operation: "add" })]))
  await run
  expect(declared(bodies[2])).not.toContain("web_run")
})

test.each(["responses", "chat"] as const)("%s 限定附件后不能用旧草稿读回项目资料，新稿可读，撤销后保留两版记录", async protocol => {
  const input = await taskInput(protocol)
  input.threadId = crypto.randomUUID()
  await createChatStorage(input.session.accountId).initialize(input.threadId)
  input.project = { id: "p", name: "专项", instructions: "项目约定甲", files: [{ name: "项目.txt", text: "项目数据甲" }] }
  input.request.messages = contextHistory(input.messages, {}, input.project)
  const task = new Task(input, () => {})
  const gate = deferred<Response>()
  const check = deferred<Response>()
  const resume = deferred<Response>()
  const save = (id: string, name: string, content: string) => call("write_file", id, { name, content })
  const read = (id: string, file_id: string) => call("read_file", id, { file_id, version: 1 })
  const bodies = scripted(turn(protocol, [save("save", "项目副本.md", "项目数据甲")]), gate.promise,
    turn(protocol, [call("list_files", "files"), save("new", "新稿.md", "仅附件新稿")]), check.promise, resume.promise,
    turn(protocol, "核对完成"))
  const run = task.run()
  await vi.waitFor(() => expect(bodies).toHaveLength(2))
  const old = task.state.artifacts![0].id
  expect(task.interaction.supplement("只采用附件")).toBe(true)
  gate.resolve(turn(protocol, [read("stale", old), call("list_files", "same")]))
  await vi.waitFor(() => expect(bodies).toHaveLength(4))
  const fresh = task.state.artifacts![1].id
  check.resolve(turn(protocol, [read("blocked", old), read("ok", fresh)]))
  await vi.waitFor(() => expect(bodies).toHaveLength(5))
  const saved = structuredClone(task.state)
  expect(task.interaction.lift()).toBe(true)
  resume.resolve(turn(protocol, [read("after", old)]))
  await run
  const result = (id: string) => task.state.calls.find(c => c.id === id)!
  expect(result("same").output).toBe("[]")
  expect(result("files").output).toBe("[]")
  expect(result("stale").phase).toBe("failed")
  expect(result("blocked").phase).toBe("failed")
  expect(result("ok").output).toContain("仅附件新稿")
  expect(result("after").output).toContain("项目数据甲")
  expect(task.state.artifacts).toHaveLength(2)
  for (const raw of bodies.slice(2, 5)) expect(raw).not.toMatch(/项目副本|项目数据甲|项目约定甲/)
  const more = deferred<Response>()
  const lifted = deferred<Response>()
  const replay = scripted(turn(protocol, [read("retry", old), call("list_files", "again"), read("newRead", fresh),
    call("write_file", "revise", { file_id: fresh, base_version: 1, content: "仅附件第二版" })]),
    more.promise, lifted.promise, turn(protocol, [call("list_files", "limitedAgain")]), turn(protocol, "已按限定处理"))
  const restored = new Task({ ...input, messageId: "next", recovery: {
    state: { ...saved, phase: "interrupted" }, content: [], release() {},
  } }, () => {})
  const continued = restored.run()
  await vi.waitFor(() => expect(replay).toHaveLength(2))
  expect(restored.interaction.lift()).toBe(true)
  more.resolve(turn(protocol, [read("restoredOld", old)]))
  await vi.waitFor(() => expect(replay).toHaveLength(3))
  expect(restored.interaction.supplement("只采用附件")).toBe(true)
  lifted.resolve(turn(protocol, [call("read_file", "blockedAgain", { file_id: fresh, version: 2 })]))
  await continued
  const after = (id: string) => restored.state.calls.find(c => c.id === id)!
  expect(after("retry").phase).toBe("failed")
  expect(JSON.parse(after("again").output!)).toEqual([{ file_id: fresh, name: "新稿.md", readonly: false, version: 1 }])
  expect(after("newRead").output).toContain("仅附件新稿")
  expect(after("revise").phase).toBe("completed")
  expect(restored.state.artifacts!.find(f => f.id === fresh)?.version).toBe(2)
  expect(after("restoredOld").output).toContain("项目数据甲")
  expect(after("blockedAgain").phase).toBe("failed")
  expect(after("limitedAgain").output).toBe("[]")
  expect(replay).toHaveLength(5)
  for (const raw of [...replay.slice(0, 2), ...replay.slice(3)]) expect(raw).not.toMatch(/项目副本|项目数据甲|项目约定甲/)

  delete saved.restrictedFrom
  const legacy = mockTurns(protocol, [read("unknown", fresh), call("list_files", "legacy")], "需要重新确认")
  const earlier = new Task({ ...input, messageId: "earlier", recovery: {
    state: { ...saved, phase: "interrupted" }, content: [], release() {},
  } }, () => {})
  await earlier.run()
  expect(earlier.state.calls.find(c => c.id === "unknown")?.phase).toBe("failed")
  expect(earlier.state.calls.find(c => c.id === "legacy")?.output).toBe("[]")
  expect(legacy).toHaveLength(2)
  for (const raw of legacy) expect(raw).not.toMatch(/项目副本|项目数据甲|项目约定甲|仅附件新稿/)
})
