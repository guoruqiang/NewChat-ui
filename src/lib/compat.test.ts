import { expect, test, vi } from "vitest"
import { sourceLink } from "@/lib/api/search"
import { publicSource } from "@/runtime/tasks/state"
import { login } from "@/test/chat"
import { legacyBrowser } from "@/test/legacy"
import { anySignal, parseUrl } from "./compat"

test("缺少 URL.canParse 时仍能解析链接并筛掉无效地址", async () => {
  legacyBrowser()
  expect(URL.canParse).toBeUndefined()
  expect(parseUrl("https://example.com/a?b=1")?.href).toBe("https://example.com/a?b=1")
  expect(parseUrl("not a url")).toBeUndefined()
  expect(sourceLink("https://example.com/page", "标题")).toEqual({ url: "https://example.com/page", title: "标题" })
  expect(sourceLink("https://")).toBeUndefined()
  expect(sourceLink("https://user:pass@example.com")).toBeUndefined()
  const session = await login()
  expect(publicSource({ url: "https://example.com/x", title: "来源" }, session)).toEqual({ url: "https://example.com/x", title: "来源" })
  expect(publicSource({ url: "::", title: "无效" }, session)).toBeUndefined()
})

test("合并信号随任一来源中止并沿用原因，不依赖 AbortSignal.any", () => {
  legacyBrowser()
  expect(AbortSignal.any).toBeUndefined()
  const first = new AbortController()
  const second = new AbortController()
  const merged = anySignal([first.signal, second.signal])
  expect(merged.aborted).toBe(false)
  second.abort("第二个")
  expect(merged.aborted).toBe(true)
  expect(merged.reason).toBe("第二个")
  first.abort("第一个")
  expect(merged.reason).toBe("第二个")

  const done = new AbortController()
  done.abort("已中止")
  const early = anySignal([new AbortController().signal, done.signal])
  expect(early.aborted).toBe(true)
  expect(early.reason).toBe("已中止")
})

test("支持 AbortSignal.any 时也不用它，Safari 会提前回收合并信号", () => {
  const any = vi.spyOn(AbortSignal, "any")
  const controller = new AbortController()
  const merged = anySignal([controller.signal])
  controller.abort()
  expect(merged.aborted).toBe(true)
  expect(any).not.toHaveBeenCalled()
})
