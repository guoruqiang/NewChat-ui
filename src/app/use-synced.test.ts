import { expect, test } from "vitest"
import { joinSaved } from "./use-synced"

type Repo = Parameters<typeof joinSaved>[0]
const repo = (headId: string | null, ...items: [id: string, parentId: string | null, text?: string][]) =>
  ({ headId, messages: items.map(([id, parentId, text = id]) => ({ parentId, message: { id, text } })) }) as unknown as Repo
const view = ({ headId, messages }: Repo) => [headId, messages.map(({ message }) => (message as unknown as { text: string }).text)]

test("页面停在旧的末尾时跟到新的末尾，内容以存储为准", () => {
  const saved = repo("b2", ["a", null, "新"], ["b1", "a"], ["b2", "b1"])
  expect(view(joinSaved(saved, repo("b1", ["a", null, "旧"], ["b1", "a"])))).toEqual(["b2", ["新", "b1", "b2"]])
  expect(view(joinSaved(saved, repo(null)))).toEqual(["b2", ["新", "b1", "b2"]])
})

test("页面停在别的分支，或有还没保存的消息时，位置不动也不丢消息", () => {
  const saved = repo("b", ["a", null], ["b", "a"], ["c", "a"])
  expect(view(joinSaved(saved, repo("c", ["a", null], ["c", "a"])))).toEqual(["c", ["a", "b", "c"]])
  expect(view(joinSaved(saved, repo("d", ["a", null], ["d", "a"])))).toEqual(["d", ["a", "b", "c", "d"]])
})
