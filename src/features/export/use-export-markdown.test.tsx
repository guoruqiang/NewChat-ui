import { AssistantRuntimeProvider, useLocalRuntime, type ThreadMessageLike } from "@assistant-ui/react"
import { act, renderHook } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { useExportMarkdown } from "./use-export-markdown"

afterEach(() => {
  vi.useRealTimers()
})

function setup(initialMessages: ThreadMessageLike[]) {
  const { result: runtime } = renderHook(() => useLocalRuntime({ run: vi.fn() }, { initialMessages }))
  const { result } = renderHook(useExportMarkdown, {
    wrapper: ({ children }) => (
      <AssistantRuntimeProvider runtime={runtime.current}>{children}</AssistantRuntimeProvider>
    ),
  })
  const create = vi.fn((_blob: Blob) => "blob:conversation")
  const revoke = vi.fn()
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.isConnected).toBe(true)
    expect(this.download).toMatch(/^对话记录-\d+\.md$/)
    expect(this.href).toBe("blob:conversation")
  })
  return { result, runtime: runtime.current, create, revoke, click }
}

test("空会话、系统消息和纯思考均不可导出", async () => {
  const { result, create, runtime } = setup([])
  expect(result.current.canExport).toBe(false)
  await act(async () => {
    runtime.thread.append({ role: "system", content: [{ type: "text", text: "系统" }] })
    runtime.thread.append({ role: "assistant", content: [{ type: "reasoning", text: "思考" }] })
  })
  expect(result.current.canExport).toBe(false)
  result.current.exportMarkdown()
  expect(create).not.toHaveBeenCalled()
})

test("下载当前分支，保留 Markdown 正文，排除系统提示词、思考和其他分支", async () => {
  const { result, runtime, create, revoke, click } = setup([
    { role: "system", content: "系统提示词" },
    { id: "q", role: "user", content: "解释 **代码**" },
    { role: "assistant", content: "旧分支" },
  ])
  const answer = "```js\n  const x = 1\n```"
  await act(async () => {
    runtime.thread.append({
      role: "assistant", parentId: "q",
      content: [{ type: "reasoning", text: "思考" }, { type: "text", text: answer }],
    })
  })
  expect(result.current.canExport).toBe(true)
  vi.useFakeTimers()
  result.current.exportMarkdown()
  expect(click).toHaveBeenCalledOnce()
  expect(document.querySelector('a[download]')).toBeNull()
  const [blob] = create.mock.calls[0]
  expect(blob.type).toBe("text/markdown;charset=utf-8")
  expect(await blob.text()).toBe(`# 对话记录\n\n## 用户\n\n解释 **代码**\n\n## 助手\n\n${answer}\n`)
  expect(revoke).not.toHaveBeenCalled()
  vi.advanceTimersByTime(40_000)
  expect(revoke).toHaveBeenCalledWith("blob:conversation")
})

test("只导出附件名，清理路径和换行，避免嵌入附件全文和图片数据", async () => {
  const { result, create } = setup([{
    role: "user",
    content: [{ type: "image", image: "data:image/png;base64,YQ==", filename: "样本.png" }],
    attachments: [{
      id: "doc", type: "document", status: { type: "complete" },
      name: "目录\\草稿`\n# 章节.pdf",
      content: [{ type: "text", text: "完整正文" }],
    }],
  }])
  expect(result.current.canExport).toBe(true)
  vi.useFakeTimers()
  result.current.exportMarkdown()
  expect(await create.mock.calls[0][0].text()).toBe(
    "# 对话记录\n\n## 用户\n\n附件 `样本.png`\n\n附件 `草稿｀ # 章节.pdf`\n",
  )
})

test("当前分支仅保留可见的引文、文件标签与回答，对拼合后的正文脱敏", async () => {
  const { result, create } = setup([
    { role: "user", content: ":nwafu-file[报告.txt] 展开", metadata: { custom: { quote: { text: "原句 sk-hidden", messageId: "m" } } } },
    { role: "assistant", content: "展开内容\ue200cite\ue202turn0search1\ue201" },
  ])
  vi.useFakeTimers()
  result.current.exportMarkdown()
  expect(await create.mock.calls[0][0].text()).toBe("# 对话记录\n\n## 用户\n\n> 原句 [已隐藏]\n\n@报告.txt 展开\n\n## 助手\n\n展开内容\n")
})

test("运行结果中的文件语法原样导出并隐藏凭据", async () => {
  const { result, create } = setup([{ role: "user", content: ":nwafu-file[核对.ts] sk-hidden", metadata: { custom: { runOutput: true } } }])
  result.current.exportMarkdown()
  expect(await create.mock.calls[0][0].text()).toContain(":nwafu-file[核对.ts] [已隐藏]")
})
