import { Buffer } from "node:buffer"
import { expect, test } from "vitest"
import { patch } from "./patch"

// 按块头核对两个文件的行号和长度，并逐字节匹配上下文与删除行，独立于生成算法。
function apply(original: string, delta: string) {
  const lines = original.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const result: string[] = []
  let from = 0
  const chunks = delta.split(/^@@ /m).slice(1)
  for (const chunk of chunks) {
    const [header, ...rows] = chunk.slice(0, -1).split("\n")
    const [, before, minus, after, plus] = /^-(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header)!.map(Number)
    const start = before - Number(minus > 0)
    expect(start).toBeGreaterThanOrEqual(from)
    result.push(...lines.slice(from, start))
    from = start
    expect(result.length).toBe(after - Number(plus > 0))
    const size = result.length
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      expect(row[0]).toMatch(/[ +-]/)
      const plain = rows[i + 1] === "\\ No newline at end of file"
      const content = row.slice(1) + (plain ? "" : "\n")
      if (plain) i++
      if (row[0] !== "+") expect(content).toEqual(lines[from++])
      if (row[0] !== "-") result.push(content)
    }
    expect(from - start).toBe(minus)
    expect(result.length - size).toBe(plus)
  }
  return Buffer.from([...result, ...lines.slice(from)].join(""))
}

test.each([
  [undefined, "新增\nvue\n"], ["删除\n末行", undefined], [undefined, ""], ["", undefined],
  ["", "\n"], ["内容", ""], ["one\n", "one"], ["末行", "末行\n"],
  ["a\nb\nc", "a\nx\nc"], ["a\r\nb\r\n", "b\r\n新\r\n"],
  ["新\n", "新\r\n"], ["\n\n", "\n"], ["x".repeat(50), "x".repeat(50)],
  ["被替换\n".repeat(1200), "替换为\n".repeat(1200) + "结束"],
])("统一差异可还原修改 #%#", (before, after) => {
  const result = patch("src/测 试.ts", before, after)
  if (before !== after && (before || after)) {
    expect(result).toContain("--- " + (before === undefined ? "/dev/null" : "a/src/测 试.ts\t") + "\n")
    expect(result).toContain("+++ " + (after === undefined ? "/dev/null" : "b/src/测 试.ts\t") + "\n")
  }
  if (before === undefined) expect(result).toContain("new file mode 100644")
  if (after === undefined) expect(result).toContain("deleted file mode 100644")
  expect(apply(before ?? "", result)).toEqual(Buffer.from(after ?? ""))
})

test("相隔 6 行的改动共用一个块，7 行及以上分块，所有块带三行上下文和正确偏移", () => {
  const input = Array.from({ length: 54 }, (_, i) => String(i)).join("\n") + "\n"
  const updated = input.replace("\n7\n", "\nseven\nnew\n").replace("\n14\n", "\n")
    .replace("\n22\n", "\n22-add\n").replace("\n46\n", "\n")
  const result = patch("a.ts", input, updated)
  expect(result.match(/^@@.*$/gm)).toEqual(["@@ -5,14 +5,14 @@", "@@ -20,7 +20,7 @@", "@@ -44,7 +44,6 @@"])
  expect(result).toContain(" 4\n 5\n 6\n-7\n+seven\n+new\n 8\n")
  expect(apply(input, result)).toEqual(Buffer.from(updated))
  expect(() => patch("../bad.ts", "a", "b")).toThrow()
  expect(() => patch("data.csv", "a", "b")).toThrow()
})

test("空文件删除与后续普通修改之间有明确的文件边界", () => {
  const delta = patch("empty.ts", "", undefined) + patch("main.ts", "a\n", "b\n")
  expect(delta).toBe("diff --git a/empty.ts b/empty.ts\ndeleted file mode 100644\n" +
    "diff --git a/main.ts b/main.ts\n--- a/main.ts\n+++ b/main.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n")
  expect(apply("a\n", delta)).toEqual(Buffer.from("b\n"))
})
