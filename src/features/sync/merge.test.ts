import { expect, test } from "vitest"
import { compare, inOrder, isAncestor, join, mergePlain, mergeThreads, stable, type FileValue, type Item, type ThreadValue } from "./merge"

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
const item = (id: string, parentId: string | null, minute: number, extra: object = {}): Item =>
  ({ parentId, message: { id, role: id[0] === "q" ? "user" : "assistant", createdAt: at(minute), ...extra } })
const thread = (messages: Item[], headId: string, rest: Partial<ThreadValue> = {}): ThreadValue =>
  ({ fields: { title: ["标题", 1] }, messages, headId, ...rest })
/** 规则要求与先后无关，所以每次都交换两边再比一遍。 */
function both(a: ThreadValue, b: ThreadValue) {
  const out = mergeThreads(a, b)
  expect(stable(mergeThreads(b, a))).toBe(stable(out))
  expect(stable(mergeThreads(out, b))).toBe(stable(out))
  return out
}
const base = [item("q1", null, 1), item("a1", "q1", 2)]

test("用每台设备的修改次数判断先后", () => {
  expect(compare({ a: 1 }, { a: 1 })).toBe("same")
  expect(compare({ a: 2, b: 1 }, { a: 1 })).toBe("after")
  expect(compare({ a: 1 }, { a: 1, b: 1 })).toBe("before")
  expect(compare({ a: 2 }, { a: 1, b: 1 })).toBe("apart")
  expect(join({ a: 2, c: 1 }, { a: 1, b: 3 })).toEqual({ a: 2, b: 3, c: 1 })
})

test("两台设备各问一句，两句都保留为分支，停在较晚的那条", () => {
  const out = both(
    thread([...base, item("q2", "a1", 3), item("a2", "q2", 4)], "a2"),
    thread([...base, item("q3", "a1", 5), item("a3", "q3", 6)], "a3"))
  expect(out.messages.map(m => [m.message.id, m.parentId])).toEqual(
    [["q1", null], ["a1", "q1"], ["q2", "a1"], ["a2", "q2"], ["q3", "a1"], ["a3", "q3"]])
  expect(out.headId).toBe("a3")
})

test("另一台设备接着问，直接停在最后一条", () => {
  const next = [...base, item("q2", "a1", 3), item("a2", "q2", 4)]
  expect(both(thread(base, "a1"), thread(next, "a2")).headId).toBe("a2")
  expect(isAncestor(next, "a1", "a2")).toBe(true)
  expect(isAncestor(next, "a2", "a1")).toBe(false)
})

test("同一条回答一边完整一边中断，用完整的", () => {
  const cut = item("a1", "q1", 2, { status: { type: "incomplete", reason: "error" }, content: "很长的未写完内容".repeat(9) })
  const full = item("a1", "q1", 2, { status: { type: "complete" }, content: "完整" })
  expect(both(thread([base[0], cut], "a1"), thread([base[0], full], "a1")).messages[1]).toEqual(full)
})

test("标题、置顶各自取较晚的修改", () => {
  const out = both(
    thread(base, "a1", { fields: { title: ["新标题", 9], pinned: [1, 2] } }),
    thread(base, "a1", { fields: { title: ["旧标题", 3], pinned: [undefined, 5], locked: [true, 1] } }))
  expect(out.fields).toEqual({ title: ["新标题", 9], pinned: [undefined, 5], locked: [true, 1] })
})

test("父消息总排在前面，时间颠倒或出现循环也不丢消息", () => {
  expect(inOrder([item("a1", "q1", 1), item("q1", null, 5)]).map(m => m.message.id)).toEqual(["q1", "a1"])
  expect(inOrder([item("q1", "a1", 1), item("a1", "q1", 2)])).toHaveLength(2)
})

test("成果接着改就用新的，各改各的就多存一份副本，同名的加序号", () => {
  const file = (texts: string[], created: number, extra: Partial<FileValue> = {}): FileValue =>
    ({ id: "f", name: "报告.md", messageId: "a1", versions: texts.map((text, i) => ({ text, created: i ? created : 1 })), ...extra })
  const merged = (a: FileValue[], b: FileValue[]) => both(thread(base, "a1", { artifacts: a }), thread(base, "a1", { artifacts: b })).artifacts!
  expect(merged([file(["一"], 1)], [file(["一", "二"], 2)])).toEqual([file(["一", "二"], 2)])
  const apart = merged([file(["一", "甲"], 5)], [file(["一", "乙"], 8)])
  expect(apart.map(f => [f.name, f.versions.at(-1)!.text])).toEqual([["报告.md", "乙"], ["报告-2.md", "甲"]])
  expect(merged([file(["一"], 1)], [file(["二"], 1, { id: "g" })]).map(f => f.name)).toEqual(["报告.md", "报告-2.md"])
  const review = (revision: number) => file(["一"], 1, { review: { revision } })
  expect(merged([review(2)], [review(1)])[0].review).toEqual({ revision: 2 })
})

test("项目两边都改了，用较晚的，另一份返回为副本。只差置顶时不留副本", () => {
  const value = (at: number, name: string, pinned?: number) => ({ at, data: { name, pinned } })
  const content = ({ name }: Record<string, unknown>) => name
  expect(mergePlain(value(1, "甲"), value(2, "乙"), content)).toEqual({ value: value(2, "乙"), copy: value(1, "甲") })
  expect(mergePlain(value(3, "甲", 1), value(2, "甲"), content)).toEqual({ value: value(3, "甲", 1), copy: undefined })
})
