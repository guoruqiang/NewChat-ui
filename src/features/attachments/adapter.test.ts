import { expect, test, vi } from "vitest"
import type { AttachmentAdapter, PendingAttachment } from "@assistant-ui/react"
import { site } from "@/config/site"
import { createAttachmentAdapter, readDocument, scanOverflow } from "./adapter"
import { limitText, textLimit, truncatedLabel, truncationNote } from "./limits"
import { noImages, supportsImages } from "./models"

async function add(adapter: AttachmentAdapter, file: File) {
  const updates = adapter.add({ file })
  if (!("next" in updates)) throw new Error("应先显示正在处理附件")
  const states: PendingAttachment[] = []
  for await (const entry of updates) states.push(entry)
  expect(states[0].status.type).toBe("running")
  expect(states[1].id).toBe(states[0].id)
  return states[1]
}

const adapter = createAttachmentAdapter(() => site.defaultModel)

test("并行扫描件合计按每份原件和压缩页中较大的值复核，移除后恢复", () => {
  const scan = { id: "a", name: "扫描.pdf", type: "document" as const, status: { type: "complete" as const },
    content: [], fileSize: 10, info: { scanBytes: 26 * 1024 * 1024 } }
  expect(scanOverflow([scan, { ...scan, id: "b" }])).toContain("附件合计上限")
  expect(scanOverflow([scan])).toBe("")
})

test("文本按保留的原始字节计算比例，Word 按字符计算", async () => {
  const value = "a".repeat(textLimit()) + "稻".repeat(textLimit())
  const signal = new AbortController().signal
  const result = await readDocument(new File([value], "记录.txt"), signal)
  expect(truncatedLabel(result.info)).toBe("已截取前 25%")
  vi.doMock("./docx", () => ({ readDocx: async () => value }))
  try {
    const word = await readDocument(new File(["示例"], "文献.docx"), signal)
    expect(truncatedLabel(word.info)).toBe("已截取前 50%")
  } finally { vi.doUnmock("./docx") }
})

test.each([
  ["数据.txt", "text/plain", "第一行\n第二行"],
  ["项目.MD", "", "# 试验材料"],
  ["分析.py", "application/octet-stream", "if ok:\n    print('样本')\n"],
  ["分析.ts", "video/mp2t", "const sample = 42"],
  ["产量.csv", "application/vnd.ms-excel", "试验区,产量\n旱地,53"],
  ["报告.json", "application/json", '{"作物":"玉米"}'],
])("%s 消息只带处理后的文字和大小，不内嵌原件", async (name, type, content) => {
  const pending = await add(adapter, new File([content], name, { type }))
  expect(pending.status.type).toBe("requires-action")
  const complete = await adapter.send(pending)
  expect(complete.status.type).toBe("complete")
  expect(complete.file).toBeUndefined()
  expect(complete).toMatchObject({ fileSize: new Blob([content]).size })
  expect(complete.content).toEqual([
    { type: "text", text: `<attachment name="${name}">\n${content}\n</attachment>` },
  ])
})

test.each([
  ["GBK", [0xd6, 0xd0, 0xce, 0xc4]],
  ["UTF-16 LE", [0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]],
  ["UTF-16 BE", [0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]],
] as const)("中文 CSV 的 %s 编码可正常读取", async (_, bytes) => {
  const pending = await add(adapter, new File([new Uint8Array(bytes)], "试验.csv"))
  const complete = await adapter.send(pending)
  expect(complete.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("中文") })
})

test("超长文档截断且保留完整字符，在附件内容里标记截断", async () => {
  const body = "文".repeat(textLimit() - 1) + "🌱"
  expect(limitText(body)).toBe(body)
  const pending = await add(adapter, new File([body + "不应发送"], 'a"<.txt'))
  const part = (await adapter.send(pending)).content[0]
  expect(part.type).toBe("text")
  if (part.type === "text") {
    expect(part.text).toContain(body + "\n\n[" + truncationNote() + "]")
    expect(part.text).not.toContain("不应发送")
    expect(part.text).not.toContain('a"<')
  }
})

test("PDF 和 Word 解析后沿用同一个长度上限和提示", async () => {
  const body = "田".repeat(textLimit() + 3)
  vi.doMock("./pdf", () => ({ readPdf: async () => ({
    text: limitText(body), info: { pages: 2, characters: body.length },
  }) }))
  vi.doMock("./docx", () => ({ readDocx: async () => body }))
  try {
    for (const name of ["报告.pdf", "报告.docx"]) {
      const pending = await add(adapter, new File(["模拟文档"], name))
      const part = (await adapter.send(pending)).content[0]
      expect(part).toMatchObject({ type: "text", text: expect.stringContaining(truncationNote()) })
    }
  } finally {
    vi.doUnmock("./pdf")
    vi.doUnmock("./docx")
  }
})

test("空文件给出提示，损坏或未完成的附件不可发送", async () => {
  const pending = await add(adapter, new File([" \n "], "空文件.txt"))
  expect(pending.status).toMatchObject({
    type: "incomplete",
    message: expect.stringContaining("没有提取到文字"),
  })
  await expect(adapter.send(pending)).rejects.toThrow("没有提取到文字")
})

test("模型切换即时限制图片，保留文字附件能力，未列入图片白名单的模型关闭图片", async () => {
  let model: string = site.defaultModel
  const adapter = createAttachmentAdapter(() => model)
  expect(adapter.accept).toContain("image/png")
  expect(supportsImages()).toBe(false)
  expect(supportsImages("未登记的模型")).toBe(false)
  model = "deepseek-chat"
  expect(adapter.accept).not.toContain("image/")
  expect(adapter.accept).toContain(".pdf")
  const image = await add(adapter, new File(["像素"], "样本.png", { type: "image/png" }))
  expect(image.status).toMatchObject({ type: "incomplete", message: noImages })
  await expect(adapter.send(image)).rejects.toThrow(noImages)
})

test("移除解析中的附件会取消读取，取消发送时不会生成消息", async () => {
  const operation = adapter.add({ file: new File(["数据"], "记录.txt") })
  if (!("next" in operation)) throw new Error("应先显示正在处理附件")
  const first = await operation.next()
  if (!first.value) throw new Error("缺少首个附件状态")
  await adapter.remove(first.value)
  expect((await operation.next()).done).toBe(true)

  const ready = await add(adapter, new File(["数据"], "记录.txt"))
  await expect(adapter.send(ready, { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: "AbortError",
  })
})

test("默认上限 40 万字符，一篇十几万字符的文献整篇保留且不提示截取", async () => {
  const { parseSite } = await import("@/config/site")
  expect(parseSite({ apiBase: "https://api.example.test" }, "https://api.example.test").maxDocumentChars).toBe(400_000)
  // 测试环境把上限设为 6 万。小于上限的正文原样返回，不带截取说明。
  const body = "稻".repeat(textLimit() - 1)
  expect(limitText(body)).toBe(body)
  expect(limitText(body)).not.toContain("已截取")
})
