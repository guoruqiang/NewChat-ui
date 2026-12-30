import { render, screen } from "@testing-library/react"
import { Suspense } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { Crash } from "@/components/layout/crash"
import { lazyPart, loadPart } from "./lazy"

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

it("断网时等联网再取，不算失败次数", async () => {
  vi.useFakeTimers()
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  const load = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue("好了")
  const result = loadPart(load)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(1)
  online.mockReturnValue(true)
  window.dispatchEvent(new Event("online"))
  expect(await result).toBe("好了")
})

it("旧文件已被新版本替换时提示刷新，其余界面不受影响", async () => {
  vi.useFakeTimers()
  const load = vi.fn().mockRejectedValue(new TypeError("404"))
  const Part = lazyPart<() => null>(load)
  render(<Crash><p>原有内容</p><Suspense><Part /></Suspense></Crash>)
  await vi.advanceTimersByTimeAsync(2500)
  vi.useRealTimers()
  expect((await screen.findByRole("alert")).textContent).toContain("网站可能已更新")
  screen.getByRole("button", { name: "刷新网页" })
  screen.getByText("原有内容")
  expect(load).toHaveBeenCalledTimes(3)
})

it("界面出错时给出说明和刷新按钮，隐藏密钥", () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const Broken = (): null => { throw new Error("出错 sk-abcdefghijklmnop") }
  render(<Crash><Broken /></Crash>)
  const { textContent } = screen.getByRole("alert")
  expect(textContent).toContain("对话保存在本机")
  expect(textContent).not.toContain("sk-abcdefghijklmnop")
})
