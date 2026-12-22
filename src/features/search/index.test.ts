import { expect, test } from "vitest"
import { createIndex } from "."

const raw = JSON.stringify({ messages: [
  { message: { role: "user", metadata: { custom: { quote: { text: "引用段落" } } },
    attachments: [{ content: [{ type: "text", text: "附件正文" }] }], content: [{ type: "text", text: "观察土壤 Earth" }] } },
  { message: { role: "assistant", content: [{ type: "reasoning", text: "思路" },
    { type: "text", text: "土壤湿度 Fields sk-hidden\ue200cite\ue202turn1search0\ue201" }] } },
] })

test("中英文标题和各分支可见正文可检索，排除思考、附件内容、凭据和引用标签", () => {
  const index = createIndex()
  index.put("a", "田间笔记", raw)
  for (const q of ["田间笔", "引用段落", "观察土壤 eArTh", "湿度 FIELDS", "田"]) {
    expect(index.search(q)).toMatchObject([{ id: "a", title: "田间笔记" }])
  }
  expect(JSON.stringify(index.search(""))).not.toMatch(/hidden|思路|附件正文|turn1/)
  for (const q of ["思路", "附件正文", "sk-hidden", "turn1search0"]) expect(index.search(q)).toEqual([])
})

test("更新和删除仅影响指定会话，旧词条立即失效", () => {
  const index = createIndex()
  index.put("a", "旧记录", raw)
  index.put("b", "其他", raw)
  index.put("a", "新记录")
  expect(index.search("旧记录")).toEqual([])
  expect(index.search("EARTH")).toMatchObject([{ id: "b" }])
  index.remove("b")
  expect(index.search("EARTH")).toEqual([])
  expect(index.search("新记录")).toMatchObject([{ id: "a" }])
})

test("运行结果中的文件语法原样检索并隐藏凭据", () => {
  const index = createIndex()
  index.put("a", "运行结果", JSON.stringify({ messages: [{ message: {
    role: "user", metadata: { custom: { runOutput: true } }, content: [{ type: "text", text: ":nwafu-file[核对.ts] sk-hidden" }],
  } }] }))
  expect(index.search(":nwafu-file[核对.ts]")).toMatchObject([{ id: "a", snippet: ":nwafu-file[核对.ts] [已隐藏]" }])
  expect(index.search("sk-hidden")).toEqual([])
})
