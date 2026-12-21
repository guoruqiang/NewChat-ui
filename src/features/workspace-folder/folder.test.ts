import { expect, test, vi } from "vitest"
import { get, set } from "idb-keyval"
import { decide, groupFiles, propose, selectedSources } from "@/features/artifacts/code/changes"
import { forgetTemporary, loadArtifact } from "@/features/artifacts/store"
import { nameTaken, unavailable } from "@/features/artifacts/types"
import { chatStore, clearChatStorage, createChatStorage, prefixFor, storage } from "@/lib/storage"
import { taskMaterials } from "@/runtime/context"
import { TaskFiles } from "@/runtime/tasks/files"
import { initialState } from "@/runtime/tasks/state"
import { resumable } from "@/runtime/tasks/recovery"
import { login } from "@/test/chat"
import { call, collectTask, mockTurns, spawn, taskInput } from "@/test/tasks"
import { bindFolder, folderGrant, forgetFolder, readFolder, writable, writeFolder, type Directory, type Folder } from "./folder"

const signal = new AbortController().signal
const MB = 1024 * 1024
function upload(name: string, text: BlobPart = "one", base = "demo") {
  const file = new File([text], name.split("/").at(-1)!)
  Object.defineProperty(file, "webkitRelativePath", { value: base + "/" + name })
  vi.spyOn(file, "arrayBuffer")
  return file
}

test("两级相对路径与根指令，隐藏、敏感、非法、忽略和跨根路径不触碰正文", async () => {
  await login()
  const excluded = [".git/a.ts", "src/node_modules/a.ts", "dist/x.ts", "src/.env", "config.yml", "lib/CONFIG.YML",
    "/abs.ts", "../escape.ts", "lib/../foo.ts", "a\\b.ts", "C:/bad.ts", "lib/%2e%2e/b.ts", "Con.ts", "sk-test.ts",
    "src/skip.ts", "lib/a.tmp.ts", "lib/a.exe"].map(name => upload(name))
  excluded.push(upload("outside.ts", "should not read", "other"))
  const folder = await readFolder([upload(".gitignore", "src/\n!src/main.ts\n*.tmp.ts\n!.env\n!config.yml"),
    upload("AGENTS.md", "一次指令 sk-test"), upload("lib/AGENTS.md", "普通数据"), upload("src/main.ts", "\uFEFF正文\r\n"),
    ...excluded], signal)
  expect(folder.instructions).toBe("一次指令 [已隐藏]")
  expect(folder.files).toMatchObject([{ name: "lib/AGENTS.md", text: "普通数据" }, { name: "src/main.ts", text: "\uFEFF正文\r\n" }])
  expect(folder.root).toBeUndefined()
  for (const file of excluded) expect(file.arrayBuffer).not.toHaveBeenCalled()
  await expect(readFolder([upload("a.ts", "", "C:")], signal)).rejects.toThrow(unavailable)
  await expect(readFolder([upload("a.ts", "", "..")], signal)).rejects.toThrow(unavailable)
})

test("二进制、无效 UTF-8、凭据原文、重名文件不进入可写副本", async () => {
  const folder = await readFolder([upload("x.ts"), upload("X.TS"), upload("secret.ts", "Bearer token123"),
    upload("bin.ts", "a\u0001b"), upload("bad.py", new Uint8Array([0xff]))], signal)
  expect(folder.files).toHaveLength(1)
  expect(folder.skipped).toEqual(expect.arrayContaining(["secret.ts", "bin.ts", "bad.py"]))
  expect(folder.skipped).toHaveLength(4)
})

test("单文件 1 MiB、总计 20 MiB 的边界可读，任一超限只列出名字，忽略规则超限则停止", async () => {
  const full = "a".repeat(MB)
  const tooLarge = upload("00.ts", full + "b")
  const extra = upload("z.ts")
  const ignored = upload(".gitignore", full + "b")
  const list = Array.from({ length: 20 }, (_, i) => upload("x" + i + ".ts", full))
  const folder = await readFolder([tooLarge, ...list, extra], signal)
  expect(folder.files).toHaveLength(20)
  expect(folder.skipped).toEqual(["00.ts", "z.ts"])
  expect(tooLarge.arrayBuffer).not.toHaveBeenCalled()
  expect(extra.arrayBuffer).not.toHaveBeenCalled()
  await expect(readFolder([ignored, extra], signal)).rejects.toThrow(".gitignore")
  expect(ignored.arrayBuffer).not.toHaveBeenCalled()
  expect(extra.arrayBuffer).not.toHaveBeenCalled()
})

test("第 2000 个空文件可用，第 2001 个不读正文，取消后不再读", async () => {
  const list = Array.from({ length: 2001 }, (_, i) => upload(String(i).padStart(4, "0") + ".ts", ""))
  const folder = await readFolder(list, signal)
  expect(folder.files).toHaveLength(2000)
  expect(folder.skipped).toEqual(["2000.ts"])
  expect(list[1999].arrayBuffer).toHaveBeenCalledTimes(1)
  await expect(readFolder([list[2000]], AbortSignal.abort())).rejects.toThrow()
  expect(list[2000].arrayBuffer).not.toHaveBeenCalled()
})

test("2000 个文件按需列出，工具回传可解析，分页不重不漏，首尾可读且只给代码提改权限", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  const files = Array.from({ length: 2000 }, (_, i) => ({ name: "src/file-" + i + (i === 1999 ? ".md" : ".ts"), text: "数据" + i }))
  input.folder = { name: "test", files, skipped: [] }
  const bodies = mockTurns("responses", [call("list_files", "first"), call("list_files", "last", { offset: 1999 })],
    [call("read_file", "head", { file_id: "F1", version: 1 }), call("read_file", "tail", { file_id: "F2000", version: 1 })], "完成")
  const { state } = await collectTask(input)
  expect(state.phase).toBe("completed")
  expect(bodies[0]).not.toMatch(/src\/file-|数据1999/)
  const [first, last, head, tail] = state.calls.map(c => JSON.parse(c.output!))
  expect(first.files[0]).toMatchObject({ file_id: "F1", name: files[0].name, can_propose: true })
  expect(last).toMatchObject({ files: [{ file_id: "F2000", name: files[1999].name, can_propose: false }], next: null })
  expect([head.content, tail.content]).toEqual(["数据0", "数据1999"])
  const access = new TaskFiles(input, state)
  access.prompt()
  const names: string[] = []
  let offset = 0
  do {
    const page = JSON.parse((await access.invoke("list_files", { offset })).output)
    names.push(...page.files.map((f: { name: string }) => f.name))
    expect(page.next === null || page.next > offset).toBe(true)
    offset = page.next
  } while (offset !== null)
  expect(names).toEqual(files.map(f => f.name))
  for (const offset of [-1, 0.1, 2000, "0"]) expect((await access.invoke("list_files", { offset })).ok).toBe(false)
  expect((await access.invoke("propose_change", { file_id: "F2000", base_version: 1, content: "x" })).ok).toBe(false)
  state.denied = ["project"]
  expect((await access.invoke("list_files", { offset: first.next })).ok).toBe(false)
  expect((await access.invoke("read_file", { file_id: "F2000", version: 1 })).ok).toBe(false)
})

test("只有根 AGENTS.md 时按指令回答，不提供写入或提改工具", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  input.folder = await readFolder([upload("AGENTS.md", "仅本轮的编码约定")], signal)
  input.folder.root = { kind: "directory", requestPermission: vi.fn() } as unknown as Directory
  const bodies = mockTurns("responses", [call("list_files", "files")], "完成")
  const { state } = await collectTask(input)
  expect(state.phase).toBe("completed")
  expect(bodies[0]).toContain("仅本轮的编码约定")
  expect(bodies.join()).not.toMatch(/propose_change|write_file/)
  expect(JSON.parse(state.calls[0].output!)).toEqual([])
  expect(await folderGrant(state, state.id)).toBeUndefined()
})

test("附件、项目、目录共用 F 编号，项目与普通资料只读，缩小范围后不能再列出、读取或提出修改", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  input.messages = [{ role: "user", id: "q", metadata: { custom: {} }, createdAt: new Date(), content: [],
    attachments: [{ id: "a", name: "a.ts", type: "document", content: [{ type: "text", text: "att" }], status: { type: "complete" } }] }]
  input.project = { id: "project", name: "p", instructions: "", files: [{ name: "project.ts", text: "proj" }] }
  input.folder = await readFolder([upload("AGENTS.md", "根指令"), upload("lib/index.ts", "code"), upload("ref.md", "ref")], signal)
  const state = initialState(input)
  const files = new TaskFiles(input, state)
  expect(files.prompt()).toContain("根指令")
  expect(JSON.parse((await files.invoke("list_files", {})).output)).toMatchObject([
    { file_id: "F1", can_propose: true }, { file_id: "F2", can_propose: false },
    { file_id: "F3", can_propose: true }, { file_id: "F4", can_propose: false },
  ])
  const materials = taskMaterials(input.messages, input.project, input.folder)
  expect(materials.map(m => [m.id, m.name])).toEqual([["F1", "a.ts"], ["F2", "project.ts"], ["F3", "lib/index.ts"], ["F4", "ref.md"]])
  expect(() => selectedSources(input.messages, [{ id: "F3", name: "A.ts", text: "clash" }])).toThrow(nameTaken)
  for (const item of materials) expect((await files.invoke("read_file", { version: 1, file_id: item.id })).output).toContain(item.text)
  for (const file_id of ["F2", "F4", "F5", "../index.ts", "lib/index.ts"]) {
    expect((await files.invoke("propose_change", { file_id, base_version: 1, content: "updated" })).ok).toBe(false)
  }
  expect((await files.invoke("propose_change", { file_id: "F3", base_version: 2, content: "updated" })).ok).toBe(false)
  state.denied = ["project"]
  expect(files.prompt()).not.toMatch(/根指令|lib\/index|project.ts|ref.md/)
  expect(JSON.parse((await files.invoke("list_files", {})).output)).toHaveLength(1)
  expect((await files.invoke("read_file", { version: 1, file_id: "F3" })).ok).toBe(false)
  expect((await files.invoke("propose_change", { file_id: "F3", base_version: 1, content: "x" })).ok).toBe(false)
  state.denied = []
  expect((await files.invoke("propose_change", { file_id: "F3", base_version: 1, content: "x" })).ok).toBe(true)
  expect((await groupFiles(state, state.id)).map(f => f.name)).toEqual(["a.ts", "lib/index.ts"])
  expect(resumable({ ...state, phase: "interrupted" })).toBe(false)
  forgetTemporary(state)
})

test("子任务只收到已指定的目录文件，主任务按需读取，工具回放不携带句柄", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  input.folder = await readFolder([upload("AGENTS.md", "根指令"), upload("a.ts", "指定数据"), upload("b.ts", "非指定数据")], signal)
  const bodies = mockTurns("responses", [spawn("核对代码", ["F1"])], "独立结果", "已整理", "完成")
  const { state } = await collectTask(input)
  expect(state.phase).toBe("completed")
  expect(bodies[0]).toContain("根指令")
  expect(bodies[0]).not.toMatch(/指定数据/)
  const child = bodies.find(body => body.includes("只读子智能体"))!
  expect(child).toContain("指定数据")
  expect(child).not.toMatch(/根指令|非指定数据|propose_change|write_file/)
  expect(JSON.stringify(state)).not.toMatch(/根指令|指定数据|requestPermission/)
})

test("冲突、撤销、目录替换及跨账号、跨会话、跨组授权均不能写入", async () => {
  const input = await taskInput()
  input.mode = "code"
  input.temporary = true
  const scope = initialState(input)
  const original = { kind: "file", name: "a.ts", getFile: vi.fn(async () => new File(["other"], "a.ts")),
    isSameEntry: vi.fn(async () => true), createWritable: vi.fn() }
  const getFileHandle = vi.fn(async () => original)
  const root = { kind: "directory", name: "project", requestPermission: vi.fn(), isSameEntry: vi.fn(async () => true),
    getDirectoryHandle: async () => ({ getFileHandle }) } as unknown as Directory
  const folder: Folder = { name: "project", root, skipped: [], files: [{ name: "src/a.ts", text: "original", original: original as unknown as FileSystemFileHandle }] }
  await bindFolder(scope, scope.id, folder, 1)
  const grant = (await folderGrant(scope, scope.id))!
  const same = () => true
  const sources = [{ id: "F1", name: "attachment.ts", text: "attachment" }, { id: "F2", name: "src/a.ts", text: "original" }]
  const batch = { files: sources, group: scope.id, messageId: scope.messageId }
  const [attachment, local] = await propose(scope, batch, "F2", "modified")
  await propose(scope, batch, "F1", "modified")
  const pending = await loadArtifact(scope, local.id)
  expect(writable(grant, pending)).toBeUndefined()
  const accepted = await decide(scope, pending, "kept")
  const other = await decide(scope, await loadArtifact(scope, attachment.id), "kept")
  expect(writable(grant, other)).toBeUndefined()
  expect(writable(grant, { ...accepted, name: "../a.ts" })).toBeUndefined()
  expect(writable(grant, { ...accepted, group: "other" })).toBeUndefined()
  expect(await folderGrant({ ...scope, threadId: "other" }, scope.id)).toBeUndefined()
  expect(await folderGrant(scope, "other")).toBeUndefined()
  expect(await writeFolder(scope, grant, [accepted, other], same)).toMatchObject([{ name: "src/a.ts", status: "文件已更改或不存在，未覆盖。" }])
  original.getFile.mockRejectedValueOnce(new DOMException("", "NotFoundError"))
  expect(await writeFolder(scope, grant, [accepted], same)).toMatchObject([{ status: "文件已更改或不存在，未覆盖。" }])
  await decide(scope, accepted, "pending")
  original.getFile.mockResolvedValue(new File(["original"], "a.ts"))
  expect(await writeFolder(scope, grant, [accepted], same)).toMatchObject([{ status: "无法写回文件。" }])
  await bindFolder(scope, "new", folder, 1)
  expect(await folderGrant(scope, scope.id)).toBeUndefined()
  expect(await writeFolder(scope, grant, [accepted], same)).toMatchObject([{ status: "无法写回文件。" }])
  await login("sk-other")
  expect(await folderGrant(scope, "new")).toBeUndefined()
  expect(original.createWritable).not.toHaveBeenCalled()
  expect(root.requestPermission).not.toHaveBeenCalled()
  forgetFolder(scope)
  forgetTemporary(scope)
})

test("暂存时外部修改，或最后复读时切换会话、撤销决定、更换授权均中止提交", async () => {
  const scope = initialState({ ...await taskInput(), mode: "code", temporary: true })
  let text = "原件", active = true
  const stream = { write: vi.fn(async () => { text = "改动" }), close: vi.fn(), abort: vi.fn() }
  const original = { kind: "file", name: "a.ts", getFile: vi.fn(async () => new File([text], "a.ts")),
    isSameEntry: async () => true, createWritable: async () => stream } as const
  const root = { kind: "directory", requestPermission: vi.fn(), isSameEntry: async () => true,
    getFileHandle: async () => original } as unknown as Directory
  const item = { id: "F1", name: "a.ts", text }
  const folder = { name: "demo", root, files: [{ ...item, original: original as unknown as FileSystemFileHandle }], skipped: [] }
  await bindFolder(scope, scope.id, folder, 0)
  const grant = (await folderGrant(scope, scope.id))!
  const [local] = await propose(scope, { files: [item], group: scope.id, messageId: scope.messageId }, "F1", "建议")
  const accepted = await decide(scope, await loadArtifact(scope, local.id), "kept")
  expect(await writeFolder(scope, grant, [accepted], () => active)).toEqual([{ name: "a.ts", status: "文件已更改或不存在，未覆盖。" }])
  expect(stream.write).toHaveBeenCalledWith("建议")
  expect(text).toBe("改动")
  text = "原件"
  stream.write.mockImplementationOnce(async () => {
    original.getFile.mockImplementationOnce(async () => { active = false; return new File([text], "a.ts") })
  })
  expect(await writeFolder(scope, grant, [accepted], () => active)).toEqual([{ name: "a.ts", status: "无法写回文件。" }])
  active = true
  stream.write.mockImplementationOnce(async () => {
    original.getFile.mockImplementationOnce(async () => {
      await decide(scope, accepted, "pending")
      return new File([text], "a.ts")
    })
  })
  expect(await writeFolder(scope, grant, [accepted], () => active)).toEqual([{ name: "a.ts", status: "无法写回文件。" }])
  const again = await decide(scope, await loadArtifact(scope, local.id), "kept")
  stream.write.mockImplementationOnce(async () => {
    original.getFile.mockImplementationOnce(async () => {
      await bindFolder(scope, "new", folder, 0)
      return new File([text], "a.ts")
    })
  })
  expect(await writeFolder(scope, grant, [again], () => active)).toEqual([{ name: "a.ts", status: "无法写回文件。" }])
  expect(stream.abort).toHaveBeenCalledTimes(4)
  expect(stream.close).not.toHaveBeenCalled()
  forgetFolder(scope)
  forgetTemporary(scope)
})

test("删除对话和清空历史同步清理授权，读取伪造记录不构成授权", async () => {
  const { accountId } = await login()
  await clearChatStorage(accountId)
  const chat = createChatStorage(accountId)
  const { remoteId } = await chat.initialize("sample")
  const prefix = prefixFor(accountId)
  const key = prefix + "folder:" + remoteId
  await set(key, { account: accountId, threadId: remoteId, group: "g", root: { kind: "directory" }, files: [] }, chatStore)
  expect(await folderGrant({ account: accountId, threadId: remoteId }, "g")).toBeUndefined()
  await storage.removeItem(prefix + "messages:" + remoteId)
  expect(await get(key, chatStore)).toBeUndefined()
  await set(key, "bad", chatStore)
  await clearChatStorage(accountId)
  expect(await get(key, chatStore)).toBeUndefined()
})
