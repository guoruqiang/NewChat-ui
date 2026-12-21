import { expect, test, vi } from "vitest"
import { selectRange } from "@/features/artifacts/selection"
import { login } from "@/test/chat"
import { picture } from "@/test/office"
import { toBlocks, toMarkdown } from "./blocks"
import { rewrite } from "./rewrite"

test("七种页面块按 GFM 边界取原文，保留标题层级、引用换行、内嵌图片及代码围栏", () => {
  const markdown = [
    "### 实验报告", "段落 **原文** $a^2$", "- 一\n- 二", "| A | B |\n| --- | --- |\n| 一\\|二 | 3 |",
    "````ts\nconst s = '<img>'\n```\n````", picture, "> 引用一\n> 引用二",
  ].join("\n\n")
  const source = { threadId: "one", messageId: "answer" }
  const blocks = toBlocks(markdown, source)
  expect(blocks.map(b => b.type)).toEqual(["heading", "paragraph", "list", "table", "code", "image", "quote"])
  expect(blocks[3]).toMatchObject({ rows: [["A", "B"], ["一|二", "3"]] })
  expect(blocks.every(b => b.source === source)).toBe(true)
  expect(new Set(blocks.map(b => b.id)).size).toBe(7)
  expect(toMarkdown(blocks)).toBe(markdown)
  expect(toBlocks(toMarkdown(blocks)).map(({ id: _id, source: _s, ...block }) => block))
    .toEqual(blocks.map(({ id: _id, source: _s, ...block }) => block))
})

test("损坏的模型图片按 Markdown 原文保留，不写入无法恢复的图片块", () => {
  const markdown = "![](data:image/png;base64,AA==)"
  expect(toBlocks(markdown)).toMatchObject([{ type: "paragraph", text: markdown }])
  expect(toBlocks("~~~`ts`\nlet x = 1\n~~~")).toMatchObject([{ type: "code", language: "ts" }])
})

test.each([false, true])("改写只发选中文字与要求，保留选区外换行和重复内容，chat=%s", async chat => {
  const session = await login()
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(chat ?
    { choices: [{ message: { content: "替换" } }] } : { output_text: "替换" }))
  vi.stubGlobal("fetch", fetch)
  const original = "头\r\n重复😊\r\n重复😊\r\n尾"
  const selected = selectRange(original, 7, 11)
  const text = await rewrite({ session, model: "gpt-6", chat }, original, selected, "精简")
  expect(text).toBe("头\r\n重复😊\r\n替换\r\n尾")
  expect(fetch).toHaveBeenCalledOnce()
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(session.apiBase + (chat ? "/v1/chat/completions" : "/v1/responses"))
  const body = JSON.parse(String(init!.body))
  const [message] = body[chat ? "messages" : "input"]
  expect(body).toEqual({ model: "gpt-6", stream: false, store: false, [chat ? "messages" : "input"]: [message] })
  expect(message.role).toBe("user")
  expect(message.content).not.toMatch(/头|尾|write_file/)
  expect(JSON.parse(message.content.split("\n").at(-1))).toEqual({ instruction: "精简", text: "重复😊" })
})

test("选区改写失败保留服务端状态和脱敏说明，不重试", async () => {
  const session = await login()
  const fetch = vi.fn(async () => Response.json({ error: { message: "稍后再试 sk-test" } }, { status: 429 }))
  vi.stubGlobal("fetch", fetch)
  await expect(rewrite({ session, model: "gpt-6", chat: false }, "头尾", selectRange("头尾", 0, 1), "重写"))
    .rejects.toMatchObject({ status: 429, serverMessage: "稍后再试 [已隐藏]" })
  expect(fetch).toHaveBeenCalledOnce()
})
