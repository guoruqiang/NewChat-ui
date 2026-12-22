import { afterEach, expect, test, vi } from "vitest"

let viewport: EventTarget & { height: number; offsetTop: number; scale: number }
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = []
const root = document.documentElement
let hidden = false

async function load(ios: boolean) {
  vi.resetModules()
  hidden = false
  viewport = Object.assign(new EventTarget(), { height: 699, offsetTop: 0, scale: 1 })
  vi.stubGlobal("visualViewport", viewport)
  // 模块随页面常驻，不提供清理函数。测试里记下监听，避免影响下一次加载。
  for (const target of [window, document]) {
    const listen = target.addEventListener.bind(target)
    vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject) => {
      added.push([target, type, listener])
      listen(type, listener)
    })
  }
  vi.stubGlobal("innerHeight", 699)
  vi.stubGlobal("scrollY", 0)
  vi.stubGlobal("CSS", { supports: () => ios })
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => hidden ? "hidden" : "visible")
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {})
  await import("./visual-viewport")
  return scroll
}

afterEach(() => {
  document.body.replaceChildren()
  for (const [target, type, listener] of added.splice(0)) target.removeEventListener(type, listener)
})

test("布局视口不变时按可视区域排版，键盘收起或双指放大后还原", async () => {
  await load(false)
  Object.assign(viewport, { height: 368, offsetTop: 20 })
  viewport.dispatchEvent(new Event("resize"))
  expect(root.style.getPropertyValue("--visible-height")).toBe("368px")
  expect(root.style.getPropertyValue("--visible-top")).toBe("20px")
  viewport.scale = 2
  viewport.dispatchEvent(new Event("resize"))
  expect(root.style.getPropertyValue("--visible-height")).toBe("")
  Object.assign(viewport, { height: 699, offsetTop: 0, scale: 1 })
  viewport.dispatchEvent(new Event("resize"))
  expect(root.style.getPropertyValue("--visible-top")).toBe("")
})

test.each([true, false])("iOS=%s 时处理整页上推和切后台，草稿保留", async ios => {
  const scroll = await load(ios)
  vi.stubGlobal("scrollY", 98)
  viewport.dispatchEvent(new Event("scroll"))
  expect(scroll).toHaveBeenCalledTimes(ios ? 1 : 0)
  viewport.scale = 2
  viewport.dispatchEvent(new Event("scroll"))
  expect(scroll).toHaveBeenCalledTimes(ios ? 1 : 0)

  const input = document.createElement("textarea")
  const button = document.createElement("button")
  document.body.append(input, button)
  input.value = "未发送的草稿"
  input.focus()
  document.dispatchEvent(new Event("visibilitychange"))
  expect(document.activeElement).toBe(input)
  hidden = true
  document.dispatchEvent(new Event("visibilitychange"))
  expect(document.activeElement === input).toBe(!ios)
  expect(input.value).toBe("未发送的草稿")
  button.focus()
  document.dispatchEvent(new Event("visibilitychange"))
  expect(document.activeElement).toBe(button)
})
