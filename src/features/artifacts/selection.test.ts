import { expect, test } from "vitest"
import { TaskFiles } from "@/runtime/tasks/files"
import { resumable, restoreState } from "@/runtime/tasks/recovery"
import { initialState } from "@/runtime/tasks/state"
import { taskInput } from "@/test/tasks"
import { grantRevision, takeRevision } from "./grant"
import { replaceRange, selectRange } from "./selection"
import { forThread, loadArtifact, saveArtifact } from "./store"
import { refOf, unavailable } from "./types"

const source = "开头🌾\r\n  重复  \r\n第二行\r\n  重复  \r\n第二行\r结尾👋"
const selected = "  重复  \r\n第二行"
const start = source.lastIndexOf(selected)
const domStart = source.replaceAll("\r\n", "\n").lastIndexOf("  重复")
const revision = selectRange(source, domStart, domStart + selected.length - 1)

test("按编辑框的 UTF-16 位置选中第二处重复段，保留原始换行、空白和表情字节", () => {
  expect(revision).toEqual({ start, end: start + selected.length, text: selected })
  for (const replacement of ["改成\n新段落🌱", ""]) {
    const result = replaceRange(source, revision, replacement)
    const bytes = (value: string) => new TextEncoder().encode(value)
    expect(bytes(result)).toEqual(bytes("开头🌾\r\n  重复  \r\n第二行\r\n" + replacement + "\r结尾👋"))
  }
  expect(replaceRange("a\r\nb", selectRange("a\r\nb", 1, 2), "")).toBe("ab")
})

test("拒绝越界、空选区、逆序、非整数、位置不符和截断的换行或表情", () => {
  for (const [start, end] of [[-1, 1], [0, source.length + 1], [1, 1], [3, 2], [1.2, 2], [2, 3], [5, 6]]) {
    expect(() => replaceRange(source, { start, end, text: source.slice(start, end) }, "错误")).toThrow(unavailable)
  }
  expect(() => replaceRange(source, { ...revision, text: "内容已变化" }, "")).toThrow(unavailable)
})

test("局部授权仅消费一次，拒绝其他文件、整稿读取、新建、错误版本及二次写入，旧版冲突保留两份", async () => {
  const input = await taskInput()
  input.temporary = true
  input.threadId = crypto.randomUUID()
  const scope = initialState(input)
  const original = await saveArtifact(scope, { name: "文档.md", text: source, by: "user", messageId: "m" })
  const target = refOf(original)
  const config = { custom: { mode: "work" } }
  grantRevision(config, target, revision)
  expect(Reflect.get(config.custom, "revision")).toEqual(revision)
  expect(JSON.parse(JSON.stringify(config))).toEqual({ custom: { mode: "work" } })
  expect(takeRevision(structuredClone(config))).toBeUndefined()
  const granted = { ...input, ...takeRevision(config) }
  expect(takeRevision(config)).toBeUndefined()
  const state = initialState(granted)
  const files = new TaskFiles(granted, state)
  expect(files.declarations.map(d => d.name)).toEqual(["write_file"])
  expect(files.prompt()).not.toContain("开头")
  expect(JSON.stringify(state)).not.toContain("重复")
  const args = { file_id: original.id, base_version: 1, content: "新文字" }
  for (const request of [
    { ...args, file_id: "F1" }, { ...args, base_version: 2 }, { ...args, name: original.name },
    { name: "新稿.md", content: "新文件" }, { ...args, revision: { start: 0, end: 5 } },
  ]) expect((await files.invoke("write_file", request)).ok).toBe(false)
  expect((await files.invoke("read_file", { file_id: original.id, version: 1 })).ok).toBe(false)
  const other = await saveArtifact(scope, { id: original.id, base: 1, text: "其他窗口的修改", by: "user" })
  const wrong = { ...granted, target: refOf(other) }
  expect((await new TaskFiles(wrong, initialState(wrong)).invoke("write_file", { ...args, base_version: 2 })).ok).toBe(false)
  expect((await files.invoke("write_file", args)).ok).toBe(true)
  expect((await files.invoke("write_file", { ...args, base_version: 3, content: "改整稿" })).ok).toBe(false)
  expect(await forThread(scope)).toHaveLength(1)
  const saved = await loadArtifact(scope, original.id)
  expect(saved.versions).toMatchObject([{ text: source }, { text: "其他窗口的修改" },
    { text: replaceRange(source, revision, "新文字"), base: 1, conflict: true }])
  state.phase = "interrupted"
  expect(resumable(state)).toBe(false)
  expect(() => restoreState(scope, { state, release() {}, content: [] })).toThrow()
})
