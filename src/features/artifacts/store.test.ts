import { get, set } from "idb-keyval"
import { expect, test } from "vitest"
import { site } from "@/config/site"
import { exportConversations, importConversations } from "@/features/export/backup"
import { listArtifacts, saveDraft } from "@/lib/files"
import { chatStore, clearChatStorage, createChatStorage, prefixFor } from "@/lib/storage"
import { initialState, limits } from "@/runtime/tasks/state"
import { TaskFiles } from "@/runtime/tasks/files"
import { call, collectTask, mockTurns, taskInput } from "@/test/tasks"
import { login } from "@/test/chat"
import { byteLength, forgetTemporary, forThread, loadArtifact, saveArtifact } from "./store"
import { fileKind, nameTaken, refOf, tooLarge, unavailable } from "./types"

async function init() {
  const input = await taskInput()
  const scope = initialState(input)
  await clearChatStorage(scope.account)
  const chat = createChatStorage(scope.account)
  await chat.initialize(input.threadId, { custom: { mode: "work" } })
  const key = prefixFor(scope.account) + "messages:" + scope.threadId
  await set(key, JSON.stringify({ headId: "question", messages: [{ parentId: null, message: input.messages[0] }] }), chatStore)
  input.persistent = true
  const change = { by: "model" as const, name: "文档.md", messageId: scope.messageId, text: "初始" }
  return { input, scope, key, chat, change }
}

test("验证扩展名、大小与安全路径，重名和大小写碰撞不覆盖", async () => {
  const { scope, change } = await init()
  for (const path of ["a.exe", "c:/a.md", "/test.txt", "../a.ts", "x/../a.txt", "x//a.txt", "./a.md",
    "x\\a.csv", "x/.git/t.md", "x/\n.md", "a. /b.md", "aux.txt", "a/%2e%2e/b.md", "a/\u202etest.css"]) {
    expect(() => fileKind(path)).toThrow()
  }
  expect(["a.md", "b.txt", "C.csv", "src/d.ts"].map(fileKind)).toEqual(["markdown", "text", "csv", "code"])
  await expect(saveArtifact(scope, { ...change, text: "a\0b" })).rejects.toThrow("二进制")
  await expect(saveArtifact(scope, { ...change, text: "长".repeat(Math.ceil(limits.artifactBytes / 3)) })).rejects.toThrow(tooLarge)
  const first = await saveArtifact(scope, change)
  await expect(saveArtifact(scope, { ...change, name: "文档.MD" })).rejects.toThrow(nameTaken)
  expect((await loadArtifact(scope, first.id)).versions).toHaveLength(1)
})

test("并发保存保留两个分支，撤回产生新版本，旧版不变，另存副本独立", async () => {
  const { scope, change } = await init()
  const { id } = await saveArtifact(scope, change)
  const versions = await Promise.all(["user", "model"].map(by => saveArtifact(scope, {
    by: by as "model" | "user", id, text: by, base: 1,
  })))
  expect(versions.map(v => v.version).sort()).toEqual([2, 3])
  const file = await loadArtifact(scope, id)
  expect(file.versions.slice(1)).toMatchObject([{ base: 1, conflict: false }, { base: 1, conflict: true }])
  expect(file.versions.slice(1).map(v => v.text).sort()).toEqual(["model", "user"])
  const restored = await saveArtifact(scope, { by: "restore", id, text: change.text, base: 3, restoredFrom: 1 })
  expect(restored.versions[3]).toMatchObject({ text: change.text, restoredFrom: 1, base: 3, version: 4 })
  const copy = await saveArtifact(scope, { ...change, name: "另存.md", copiedFrom: { id, version: 4 } })
  expect(copy.id).not.toBe(id)
  expect(copy.versions).toHaveLength(1)
  await expect(saveArtifact(scope, { id, by: "user", text: "越权", base: 999 })).rejects.toThrow(unavailable)
})

test("配额在同一事务内累计原件和所有历史版本，空间不足时不落半份文件", async () => {
  const { scope, change } = await init()
  const previous = site.maxStorageMB
  try {
    site.maxStorageMB = 10 / 1024 / 1024
    const file = await saveArtifact(scope, change)
    expect(file.size).toBe(byteLength(change.text))
    await expect(saveArtifact(scope, { by: "user", id: file.id, text: "新稿", base: 1 })).rejects.toThrow(/上限/)
    await expect(saveDraft(scope.account, scope.threadId, "doc", {
      blob: new Blob(["12345"]), name: "a", size: 5, sha256: "test", type: "text/plain", addedAt: 1,
    })).rejects.toThrow(/上限/)
    expect((await loadArtifact(scope, file.id)).version).toBe(1)
    await clearChatStorage(scope.account)
    expect(await forThread(scope)).toEqual([])
  } finally { site.maxStorageMB = previous }
})

test("同一账号其他项目不可读，未授权编号、上传原件和未指定的历史版本不可改", async () => {
  const { scope, change, chat, input } = await init()
  await chat.initialize("another", { custom: { projectId: "another-project" } })
  const foreign = await saveArtifact({ ...scope, threadId: "another" }, change)
  const local = await saveArtifact(scope, { ...change, text: "可见版本" })
  await saveArtifact(scope, { id: local.id, by: "user", text: "不应看到的后续版本", base: 1 })
  input.project = { id: "p", name: "授权项目", instructions: "", files: [{ name: "原文.txt", text: "原件资料" }] }
  const files = new TaskFiles(input, { ...scope, target: refOf(local) })
  const list = await files.invoke("list_files", {})
  expect(list.output).toContain("原文.txt")
  expect(list.output).not.toContain(foreign.id)
  for (const file_id of [foreign.id, "../文档.md", "unknown"]) {
    expect((await files.invoke("read_file", { file_id, version: 1 })).ok).toBe(false)
    expect((await files.invoke("write_file", { file_id, base_version: 1, content: "越权" })).ok).toBe(false)
  }
  expect((await files.invoke("read_file", { file_id: "F1", version: 1 })).output).toContain("原件资料")
  expect((await files.invoke("write_file", { file_id: "F1", base_version: 1, content: "试图覆盖" })).ok).toBe(false)
  expect((await files.invoke("read_file", { file_id: local.id, version: 1 })).output).toContain("可见版本")
  expect((await files.invoke("read_file", { file_id: local.id, version: 2 })).ok).toBe(false)
  scope.denied.push("project")
  expect((await files.invoke("read_file", { file_id: "F1", version: 1 })).ok).toBe(false)
  await expect(loadArtifact(scope, foreign.id)).rejects.toThrow(unavailable)
  await chat.delete(scope.threadId)
  expect((await listArtifacts(scope.account)).map(f => f.id)).toEqual([foreign.id])
  await expect(saveArtifact(scope, change)).rejects.toThrow(unavailable)
  await login("sk-other-account")
  await expect(loadArtifact(scope, local.id)).rejects.toThrow(unavailable)
})

test.each(["responses", "chat"] as const)("%s 工具声明允许省略参数，新建时忽略空编号和版本 1，不放宽已有文件的授权", async protocol => {
  const { input } = await init()
  const save = call("write_file", "new", { name: "观测.md", file_id: "", base_version: 1, content: "# 观测\n降水 12 毫米" })
  const bodies = mockTurns(protocol, [save], "已保存")
  const { state } = await collectTask({ ...input, request: { ...input.request, protocol } })
  expect(state.artifacts).toMatchObject([{ name: "观测.md", version: 1 }])
  const tools: { name: string; strict?: boolean }[] = JSON.parse(bodies[0]).tools.map((tool: { function?: object }) => tool.function ?? tool)
  expect(tools.find(tool => tool.name === "write_file")?.strict).toBe(false)
  expect(tools.find(tool => tool.name === "read_file")?.strict).toBe(false)

  const files = new TaskFiles(input, { ...state, artifacts: [] })
  for (const args of [
    { file_id: "", base_version: 2, name: "a.md" }, { file_id: "", base_version: 1 }, { base_version: 1, name: "a.md" },
    { file_id: " ", base_version: 1, name: "a.md" }, { file_id: "F1", base_version: 1, name: "a.md" },
  ]) expect((await files.invoke("write_file", { ...args, content: "越权" })).ok).toBe(false)
})

test("任务写入代码保留引号和换行，重复调用只写一份，临时文件不写入本机", async () => {
  const { input, scope } = await init()
  const text = '.task-header { mask-image: none; }\nspan::after { content: "中文"; }'
  const save = call("write_file", "task-write", { name: "assets/styles.css", content: text })
  const bodies = mockTurns("responses", [save], [save], "已完成")
  const result = await collectTask({ ...input, temporary: true })
  expect(result.state.calls).toHaveLength(1)
  expect(result.state.artifacts).toHaveLength(1)
  const id = result.state.artifacts![0].id
  const temp = { ...scope, temporary: true }
  expect((await loadArtifact(temp, id)).versions[0].text).toBe(text)
  expect(await listArtifacts(scope.account)).toEqual([])
  expect(bodies).toHaveLength(3)
  forgetTemporary(temp)
  expect(await forThread(temp)).toEqual([])
})

test("导入重建成果和副本关联，伪造路径、跨对话引用和未来版本均无法获得访问权", async () => {
  const { input, scope, key } = await init()
  mockTurns("responses", [call("write_file", "save", { name: "统计.csv", content: "数量,金额\n1,100" })], "完成")
  const { state } = await collectTask(input)
  const id = state.artifacts![0].id
  await saveArtifact(scope, { by: "user", id, base: 1, text: "手动" })
  await saveArtifact(scope, { by: "user", name: "副本.csv", copiedFrom: { id, version: 2 }, text: "副本", messageId: scope.messageId })
  const raw = await exportConversations(scope.account)
  const backup = JSON.parse(raw)
  const before = await get(key, chatStore)
  const files = backup.conversations[0].artifacts
  files[0].versions[1].base = 2
  await expect(importConversations(scope.account, JSON.stringify(backup))).rejects.toThrow()
  files[0].versions[1].base = 1
  files[1].copiedFrom.id = "foreign"
  await expect(importConversations(scope.account, JSON.stringify(backup))).rejects.toThrow()
  files[0].name = "../other.csv"
  await expect(importConversations(scope.account, JSON.stringify(backup))).rejects.toThrow()
  expect(await get(key, chatStore)).toEqual(before)
  expect(await importConversations(scope.account, raw)).toBe(1)
  const other = (await listArtifacts(scope.account)).filter(f => f.threadId !== scope.threadId)
  expect(other).toHaveLength(2)
  expect(other[0].id).not.toBe(id)
  const moved = { account: scope.account, threadId: other[0].threadId }
  expect((await loadArtifact(moved, other[1].id)).copiedFrom).toEqual({ id: other[0].id, version: 2 })
  expect((await loadArtifact(moved, other[0].id)).versions[1].text).toBe("手动")
})


test("模型写入失败不生成下载项，保留具体原因并允许用新编号修正", async () => {
  const { input, scope } = await init()
  const bad = call("write_file", "wrong", { name: "../../破坏.txt", content: "错误" })
  mockTurns("responses", [bad], "保存失败")
  const failed = await collectTask(input)
  expect(failed.state.phase).toBe("failed")
  expect(failed.state.calls[0].output).toContain("安全的相对路径")
  expect(failed.state.artifacts).toBeUndefined()
  expect(await forThread(scope)).toHaveLength(0)
  mockTurns("responses", [bad], [call("write_file", "fixed", { name: "正确.txt", content: "好的" })], "保存成功")
  const result = await collectTask({ ...input, messageId: "new" })
  expect(result.state.phase).toBe("completed")
  expect(result.state.artifacts).toHaveLength(1)
  expect(await forThread(scope)).toHaveLength(1)
})
