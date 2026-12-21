import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useLocalRuntime } from "@assistant-ui/react"
import { render, screen } from "@testing-library/react"
import { expect, test } from "vitest"
import { login } from "@/test/chat"
import ChartBlock from "./chart-block"
import { MarkdownText } from "./markdown-text"

const series = [{ name: "甲", data: [1, 4, 3] }, { name: "乙", data: [2, 5, 4] }]
const data = { type: "bar", title: "降水量", x: ["一月", "二月", "三月"], series }

test.each([["bar", "rect", 6], ["line", "polyline", 2], ["scatter", "circle", 6], ["pie", "circle", 6]] as const)(
  "%s 以 SVG 呈现全部系列、图例和数据", (type, element, count) => {
    const code = JSON.stringify({ ...data, type, x: type === "scatter" ? [1, 2, 10] : data.x })
    const { container } = render(<ChartBlock code={code}>{code}</ChartBlock>)
    expect(container.querySelectorAll("svg " + element)).toHaveLength(count)
    expect(screen.getByText("降水量")).toBeDefined()
    expect(screen.getByText("甲")).toBeDefined()
    expect(screen.getByText("乙")).toBeDefined()
    expect(container.querySelector("title")?.textContent).toContain("1")
    const descriptions = screen.getAllByRole("img").map(node => document.getElementById(node.getAttribute("aria-describedby")!)!.textContent).join("")
    expect(descriptions).toContain(type === "scatter" ? "甲 · 1 = 1" : "甲 · 一月 = 1")
    expect(descriptions).toContain(type === "scatter" ? "乙 · 1 = 2" : "乙 · 一月 = 2")
    if (type === "scatter") {
      const points = [...container.querySelectorAll("circle")].map(c => Number(c.getAttribute("cx")))
      expect(points[1] - points[0]).toBeLessThan(points[2] - points[1])
    }
    expect(container.textContent).not.toContain(code)
  },
)
test.each([
  "无法解析", "null", "{}", '{"type":"bar","x":[1],"series":[{"name":"甲","data":[1e999]}]}',
  ...[{ type: "area" }, { title: 1 }, { x: [1, 2, "3"] }, { x: [] }, { x: [1, 2] },
    { series: [] }, { series: [null] }, { series: [{ data: [1, 2, 3] }] },
    { series: [{ name: "甲", data: [0, "2", 1] }] }, { type: "pie", series: [{ name: "甲", data: [0, 0, 0] }] },
    { type: "pie", series: [{ name: "甲", data: [1, -1, 3] }] }].map(change => JSON.stringify({ ...data, ...change })),
])("图表数据错误提示并保留原文 %s", code => {
  const { container } = render(<ChartBlock code={code}><pre>{code}</pre></ChartBlock>)
  expect(screen.getByRole("alert").textContent).toBe("图表数据格式错误")
  expect(container.querySelector("pre")?.textContent).toBe(code)
  expect(container.querySelector("svg")).toBeNull()
})

function Reply({ text }: { text: string }) {
  const runtime = useLocalRuntime({ run: async () => ({}) }, { initialMessages: [{ role: "assistant", content: text }] })
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Messages>{() => <MessagePrimitive.Parts components={{ Text: MarkdownText }} />}</ThreadPrimitive.Messages>
  </AssistantRuntimeProvider>
}

test("关闭小工具后 chart 和 html-widget 都只显示原文", async () => {
  const session = await login()
  localStorage.setItem("new-api-chat:" + (session.keyId ?? session.accountId) + ":feature:widgets", "off")
  const code = JSON.stringify(data)
  const { container } = render(<Reply text={"```chart\n" + code + "\n```\n\n```html-widget\n<button>测试</button>\n```"} />)
  expect(await screen.findByText(code)).toBeDefined()
  expect(screen.getByText("<button>测试</button>")).toBeDefined()
  expect(container.querySelector("iframe, [data-slot=chart]")).toBeNull()
})

test("跨越负正最大有限数值时横纵坐标和刻度仍为有限值", () => {
  const x = [-Number.MAX_VALUE, 0, Number.MAX_VALUE]
  const code = JSON.stringify({ type: "line", x, series: [{ name: "范围", data: x }] })
  const { container } = render(<ChartBlock code={code}>{code}</ChartBlock>)
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/)
  expect([...container.querySelectorAll("circle")].map(point => Number(point.getAttribute("cy")))).toEqual([170, 95, 20])
})
