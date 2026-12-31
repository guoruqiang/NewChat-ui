import { expect, test, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  MessagePrimitive,
  useLocalRuntime,
} from "@assistant-ui/react"
import { MarkdownText } from "./markdown-text"

function Reply({ text }: { text: string }) {
  const runtime = useLocalRuntime(
    { run: async () => ({}) },
    { initialMessages: [{ role: "assistant", content: text }] },
  )
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Messages>
        {() => <MessagePrimitive.Parts components={{ Text: MarkdownText }} />}
      </ThreadPrimitive.Messages>
    </AssistantRuntimeProvider>
  )
}

test.each([
  ["$x^2$", false],
  ["$$x^2$$", true],
  ["\\(x^2\\)", false],
  ["\\[x^2\\]", true],
  ["$$\nx^2\n$$", true],
] as const)("公式 %s 渲染成对应的行内或独立公式", async (text, display) => {
  const { container } = render(<Reply text={text} />)
  await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull(), { timeout: 5000 })
  expect(container.querySelector("annotation")?.textContent).toBe("x^2")
  expect(!!container.querySelector(".katex-display")).toBe(display)
})

test("反引号和代码围栏内的公式保留原文，金额不误判为公式", async () => {
  const { container } = render(<Reply text={"$5 and $7，实际公式 $a+b$。\n\n`$x$`\n\n```\n\\[a^2\\]\n```"} />)
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(1))
  expect(container.querySelector(".aui-md-inline-code")?.textContent).toBe("$x$")
  expect(container.querySelector("pre")?.textContent).toContain("\\[a^2\\]")
  expect(container.textContent).toContain("$5 and $7")
})

test("原始脚本、事件属性和脚本链接不进入页面，外部图片默认不加载", async () => {
  const marker = vi.fn()
  vi.stubGlobal("unsafeRun", marker)
  const { container } = render(
    <Reply
      text={[
        "<script>unsafeRun()</script>",
        '<img src="bad" onerror="unsafeRun()">',
        "[测试链接](javascript:unsafeRun%28%29)",
        "![外部图片](https://example.invalid/track.png)",
        "$\\href{javascript:unsafeRun()}{x}$",
        "**正常内容**",
      ].join("\n\n")}
    />,
  )
  await screen.findByText("正常内容")
  await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull())
  expect(container.querySelector("script, img, [onerror], [onclick], a[href^='javascript:']")).toBeNull()
  expect(screen.getByRole("button", { name: /从 example.invalid 加载/ })).toBeDefined()
  expect(marker).not.toHaveBeenCalled()
})

test("模型不加代码块直接给出 SVG 或网页代码时，按代码显示，不留空白", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">\n\n  <path d="M0 0"/>\n</svg>'
  const page = "<!DOCTYPE html>\n<html><body>\n\n" + svg + "\n<p>正文</p></body></html>"
  for (const [text, code] of [[svg, svg], ["画好了：\n\n" + svg + "\n\n要改颜色吗", svg], [page, page], [svg.slice(0, 80), svg.slice(0, 80)]]) {
    const { container, unmount } = render(<Reply text={text} />)
    await waitFor(() => expect(container.querySelector("pre")?.textContent?.trim()).toBe(code.trim()))
    expect(container.querySelector("path[d='M0 0']")).toBeNull()
    if (text.includes("要改")) expect(container.textContent).toMatch(/画好了：.*要改颜色吗/s)
    unmount()
  }
  // 已经在代码块里的不动。
  const { container } = render(<Reply text={"```xml\n" + svg + "\n```\n\n完"} />)
  await waitFor(() => expect(container.querySelector("pre")?.textContent?.trim()).toBe(svg))
  expect(container.textContent).not.toContain("```")
})

test("代码高亮保留缩进，未知语言回退为可复制的原文", async () => {
  const user = userEvent.setup()
  const { container } = render(
    <Reply text={"```python\n  print('世界')\n```\n\n```no-lang-here\nabc\n```"} />,
  )
  await waitFor(() => expect(container.querySelector(".shiki")).not.toBeNull(), { timeout: 5000 })
  expect(container.querySelector("pre")?.textContent).toContain("  print('世界')")
  expect(container.querySelectorAll("pre")[1]?.textContent).toContain("abc")
  await user.click(screen.getAllByRole("button", { name: "复制代码" })[0])
  expect(await navigator.clipboard.readText()).toContain("  print('世界')")
})

test("流程图使用隔离的图片，支持缩放，错误时保留源码", async () => {
  const user = userEvent.setup()
  render(
    <Reply
      text={"```mermaid\nflowchart LR\nA[数据] --> B[分析]\n```\n\n```mermaid\nflowchart TD\nA -->\n```"}
    />,
  )
  const img = await screen.findByRole("img", { name: "Mermaid 图表" }, { timeout: 5000 })
  const src = decodeURIComponent(img.getAttribute("src") ?? "")
  expect(src).toContain("<svg")
  expect(src).toContain("分析")
  expect(src).not.toContain("@import")
  expect(src).not.toContain("fonts.googleapis")
  expect(screen.getByText("无法绘制图表，已显示源代码。")).toBeDefined()
  await user.click(screen.getByRole("button", { name: "全屏查看图表" }))
  await user.click(screen.getByRole("button", { name: "放大" }))
  await user.keyboard("{Escape}")
  expect(screen.queryByRole("dialog")).toBeNull()
})
