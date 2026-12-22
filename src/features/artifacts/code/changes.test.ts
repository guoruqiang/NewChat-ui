import { expect, test } from "vitest"
import type { ThreadMessage } from "@assistant-ui/react"
import { clearChatStorage, createChatStorage } from "@/lib/storage"
import { activeTask } from "@/runtime/tasks/active"
import { TaskFiles } from "@/runtime/tasks/files"
import { initialState } from "@/runtime/tasks/state"
import { login } from "@/test/chat"
import { call, collectTask, mockTurns, taskInput } from "@/test/tasks"
import { forThread, loadArtifact, saveArtifact } from "../store"
import { badPath, nameTaken, unavailable } from "../types"
import { bundle, chosenText, decide, groupFiles, missing, partial, propose, selectedSources, stale } from "./changes"
import { diff, tree } from "./diff"
import { staticDocument } from "./preview"

const sources = [
  { id: "F1", name: "src/index.html", text: "<p>原件</p>" },
  { id: "F2", name: "src/layout.css", text: "p { width: 900px; }" },
]
const fixed = "p { width: 100%; }"
const asUser = (files = sources, truncated = false): ThreadMessage => ({
  role: "user", id: "question", createdAt: new Date(), metadata: { custom: {} },
  content: [{ type: "text", text: "审查" }],
  attachments: files.map(({ name, text, id }) => ({
    id, name, type: "document" as const, contentType: "text/plain", status: { type: "complete" as const },
    content: [{ type: "text" as const, text: `<attachment name="${name}">\n${text}\n</attachment>` }],
    info: { characters: text.length, percent: truncated ? 90 : undefined },
  })),
})

async function init() {
  const input = await taskInput()
  input.mode = "code"
  input.messages = [asUser()]
  const scope = initialState(input)
  await clearChatStorage(scope.account)
  const chat = createChatStorage(scope.account)
  await chat.initialize(input.threadId, { custom: { mode: "code", projectId: "p" } })
  const batch = { files: sources, group: scope.id, messageId: scope.messageId }
  return { input, scope, batch, chat }
}

test("只选最后一问的完整代码，编号与分工一致，保留原文的嵌套标签、尾行与引号", () => {
  const nested = '<attachment name="x">\n正文\n</attachment>\r\n'
  expect(selectedSources([asUser(), asUser([{ ...sources[0], name: "备注.txt" }, { ...sources[1], text: nested }])]))
    .toEqual([{ ...sources[1], text: nested }])
  expect(selectedSources([asUser(), asUser([])])).toBeUndefined()
  expect(selectedSources([asUser([])], [])).toEqual([])
  expect(() => selectedSources([asUser(sources, true)])).toThrow(partial)
  expect(() => selectedSources([asUser([...sources, { ...sources[0], name: "SRC/Index.HTML" }])])).toThrow(nameTaken)
  for (const name of ["../index.html", "src/../a.ts", "C:/x.ts", "//x.ts", "src\\x.ts", "%2E%2E/b.ts", "目录/\u202ecss.ts"]) {
    expect(() => selectedSources([asUser([{ ...sources[1], name }])])).toThrow(badPath)
  }
})

test.each(["responses", "chat"] as const)("%s 编程模式没有代码附件时可直接回答或新建代码文件，不进入审查", async protocol => {
  const { input, scope } = await init()
  const note = asUser([{ id: "F1", name: "需求.txt", text: "输出乘法表" }])
  for (const [message, reply] of [[asUser([]), "```python\nprint(1)\n```"], [note, "按需求写好了"]] as const) {
    const bodies = mockTurns(protocol, reply)
    const { state, error } = await collectTask({ ...input, request: { ...input.request, protocol }, messages: [message] })
    expect(error).toBeUndefined()
    expect(state).toMatchObject({ mode: "code", phase: "completed" })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain("write_file")
    expect(bodies[0]).not.toContain("propose_change")
  }
  const save = call("write_file", "save", { name: "table.py", content: "print(81)" })
  const illegal = call("propose_change", "edit", { file_id: "F1", base_version: 1, content: "越权" })
  mockTurns(protocol, [save], "已保存")
  const { state } = await collectTask({ ...input, request: { ...input.request, protocol }, messages: [asUser([])] })
  expect(state.phase).toBe("completed")
  expect(state.artifacts).toMatchObject([{ name: "table.py", kind: "code", version: 1 }])
  const [file] = await forThread(scope)
  expect(file.group).toBeUndefined()
  mockTurns(protocol, [illegal], "不应执行")
  expect((await collectTask({ ...input, request: { ...input.request, protocol }, messages: [asUser([])] })).state.phase).toBe("failed")
  expect(await forThread(scope)).toHaveLength(1)
})

test("已截取的代码在请求前拦截，不创建副本", async () => {
  const { input, scope } = await init()
  const bodies = mockTurns("responses")
  const result = await collectTask({ ...input, messages: [asUser(sources, true)] })
  expect(result.state.phase).toBe("failed")
  expect(result.state.events.at(-1)?.text).toContain(partial)
  expect(bodies).toHaveLength(0)
  expect(await forThread(scope)).toHaveLength(0)
})

test("修改建议仅能按获准的代码编号和准确基础版本提交，不改项目资料和其他会话", async () => {
  const { input, scope, batch, chat } = await init()
  await chat.initialize("other", { custom: { projectId: "other-project" } })
  const other = { ...scope, threadId: "other" }
  const [foreign] = await propose(other, batch, "F2", "其他项目独有内容")
  input.project = { id: "p", name: "本项目", instructions: "", files: [{ name: "ref.ts", text: "项目参考" }] }
  const files = new TaskFiles(input, scope)
  expect(files.prompt()).not.toContain(foreign.id)
  expect(files.declarations.map(f => f.name)).toEqual(["list_files", "read_file", "propose_change"])
  const args = { file_id: "F2", base_version: 1, content: fixed }
  expect((await files.invoke("read_file", { file_id: "F2", version: 1 })).output).toContain(sources[1].text)
  expect((await files.invoke("read_file", { file_id: "F3", version: 1 })).output).toContain("项目参考")
  for (const file_id of [foreign.id, "src/../../outside.ts", "src/layout.css", "F4"]) {
    expect((await files.invoke("read_file", { file_id, version: 1 })).ok).toBe(false)
    expect((await files.invoke("propose_change", { ...args, file_id })).ok).toBe(false)
  }
  for (const change of [{ file_id: "F3" }, { base_version: 0 }, { base_version: 2 }, { name: "renamed.ts" }, { content: sources[1].text }]) {
    expect((await files.invoke("propose_change", { ...args, ...change })).ok).toBe(false)
  }
  expect((await files.invoke("write_file", args)).ok).toBe(false)
  expect(await forThread(scope)).toHaveLength(0)
  await expect(groupFiles(scope, scope.id)).rejects.toThrow(unavailable)
  expect((await files.invoke("propose_change", args)).ok).toBe(true)
  expect(scope.artifacts).toHaveLength(2)
  expect((await files.invoke("propose_change", args)).ok).toBe(false)
  await expect(decide(scope, await loadArtifact(other, (await forThread(other))[1].id), "kept")).rejects.toThrow(unavailable)
  await login("sk-new-account")
  await expect(groupFiles(scope, scope.id)).rejects.toThrow(unavailable)
})

test("两份建议分别接受、放弃和撤销，刷新保留选择，旧标签页无法覆盖新决定", async () => {
  const { scope, batch } = await init()
  const [html, css] = await propose(scope, batch, "F1", "<p>建议</p>")
  await propose(scope, batch, "F2", fixed)
  const before = await loadArtifact(scope, css.id)
  expect(chosenText(before)).toBe(sources[1].text)
  await expect(bundle([before], true)).rejects.toThrow(missing)
  await decide(scope, await loadArtifact(scope, html.id), "discarded")
  const current = await decide(scope, before, "kept")
  expect(chosenText(current)).toBe(fixed)
  await expect(decide(scope, before, "discarded")).rejects.toThrow(stale)
  const refreshed = await groupFiles(scope, scope.id)
  expect(refreshed.map(chosenText)).toEqual([sources[0].text, fixed])
  expect(refreshed.map(f => f.versions[0].text)).toEqual(sources.map(f => f.text))
  const { nodes } = tree(refreshed)
  expect(nodes).toMatchObject([
    { name: "src", kind: "folder", depth: 0 }, { name: "index.html", decision: "discarded", depth: 1 },
    { name: "layout.css", decision: "kept", additions: 1, deletions: 1 },
  ])
  expect(chosenText(await decide(scope, current, "pending"))).toBe(sources[1].text)
  await expect(decide(scope, before, "kept")).rejects.toThrow(stale)
})

test("基础版本变更时拒绝决定、重新提议与打包，更新的内容保持原样", async () => {
  const { scope, batch } = await init()
  const [, { id }] = await propose(scope, batch, "F2", fixed)
  const old = await loadArtifact(scope, id)
  const latest = await saveArtifact(scope, { id, base: 1, by: "user", text: "用户的新版本" })
  await expect(decide(scope, old, "kept")).rejects.toThrow(stale)
  await expect(propose(scope, batch, "F1", "<h1>另一份建议</h1>")).rejects.toThrow(stale)
  expect(() => chosenText(latest)).toThrow(stale)
  await expect(bundle([latest], false)).rejects.toThrow(stale)
  expect((await loadArtifact(scope, id)).versions.map(v => v.text)).toEqual([sources[1].text, "用户的新版本"])
  expect((await groupFiles(scope, scope.id))[0].review?.content).toBeUndefined()
})

test("拒绝编程授权后，同批工具也不能提交建议", async () => {
  const { input, scope } = await init()
  const bodies = mockTurns("responses", [
    call("request_user_input", "permit", { question: "提出修改？", scope: "propose_change" }),
    call("propose_change", "edit", { file_id: "F2", content: fixed, base_version: 1 }),
  ], "未提交")
  const result = await collectTask(input, state => {
    if (state.question) activeTask(state.id, input.session)!.interaction.answer(state.question.id, false)
  })
  expect(result.state.denied).toContain("propose_change")
  expect(result.state.calls[1]).toMatchObject({ phase: "failed", output: "用户已禁止该操作，未执行。" })
  expect(JSON.parse(bodies[1]).tools.map((tool: { name: string }) => tool.name)).not.toContain("propose_change")
  expect(await forThread(scope)).toHaveLength(0)
})

test("差异逐行保留上下文、空文件和换行，大段替换分屏可核对到最后一行", () => {
  expect(diff("a\nb\nc\nd\ne", "a\nx\nc\ny\ne")).toMatchObject({
    additions: 2, deletions: 2, pages: 1,
    lines: ["context", "removed", "added", "context", "removed", "added", "context"].map(kind => ({ kind })),
  })
  expect(diff("", "a\n").lines).toEqual([{ kind: "added", text: "a" }, { kind: "added", text: "" }])
  expect(diff("a\nb", "").deletions).toBe(2)
  const long = "a\n".repeat(1599) + "尾一"
  const after = "b\n".repeat(1599) + "尾二"
  const first = diff(long, after)
  expect(first).toMatchObject({ pages: 8, additions: 1600, deletions: 1600 })
  expect(first.lines).toHaveLength(400)
  expect(diff(long, after, 7).lines.at(-1)).toEqual({ kind: "added", text: "尾二" })
})

test("静态预览仅重建白名单节点，外链、事件、脚本、SVG、目录外资源与头部跳转不进入页面", () => {
  const files = new Map([["view/index.html", [
    '<meta http-equiv="refresh" content="0;url=/outside"><body onload="outside()">',
    '<link rel="stylesheet" href="../outside.css"><script>test()</script><a href="/outside">正文</a>',
    '<svg><script>outside</script></svg><img src="data:image/svg+xml;outside" onerror="outside()">',
    '<button onclick="outside()">按钮</button><p>&lt;script&gt;</p><iframe src="/outside"></iframe>',
  ].join("")], ["outside.css", "p{color:green}"]])
  const safe = staticDocument("view/index.html", files)
  expect(safe).not.toMatch(/outside|onerror|onclick|onload|<script|<svg|<iframe|green/i)
  expect(safe).toContain("script-src 'none'")
  expect(safe).toContain("<a>正文</a>")
  expect(safe).toContain("<button disabled>")
  expect(safe).toContain("&lt;script&gt;")
  expect(() => staticDocument("other.html", files)).toThrow()
  expect(() => staticDocument("outside.css", files)).toThrow()
  expect(() => staticDocument("x.html", new Map([["x.html", "<div><span>".repeat(100)]]))).toThrow()
})

test("代码副本和已接受的修改都拒绝打包含当前密钥的文件", async () => {
  const { input, scope, batch } = await init()
  const raw = "const example = '" + input.session.apiKey + "'"
  const [file] = await propose(scope, { ...batch, files: [{ id: "F1", name: "index.js", text: raw }] }, "F1", raw + "\n")
  const current = await loadArtifact(scope, file.id)
  await expect(bundle([current], false)).rejects.toThrow("包含密钥")
  const kept = await decide(scope, current, "kept")
  await expect(bundle([kept], true)).rejects.toThrow("包含密钥")
})

test("斯洛伐克语标识和文件名可按原内容打包", async () => {
  const { scope, batch } = await init()
  const text = "export const locale = 'sk-SK'"
  const [file] = await propose(scope, { ...batch, files: [{ id: "F1", name: "sk-SK.js", text }] }, "F1", text + "\n")
  const blob = await bundle([await loadArtifact(scope, file.id)], false)
  const zip = await (await import("jszip")).default.loadAsync(await blob.arrayBuffer())
  expect(await zip.file("sk-SK.js")?.async("string")).toBe(text)
})
