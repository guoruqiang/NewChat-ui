import { afterEach, expect, it, vi } from "vitest"
import en from "./en"
import { zhCN } from "./zh-CN"
import { formatPhrase, getLanguage, initLanguage, setLanguage, translate } from "."

afterEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  await initLanguage()
})

it("英文词条完整、非空，参数名和出现次数与中文一致", () => {
  expect(new Set(zhCN).size).toBe(zhCN.length)
  expect(Object.keys(en).sort()).toEqual([...zhCN].sort())
  const params = (s: string) => s.match(/\{\w+\}/g)?.sort() ?? []
  for (const phrase of zhCN) {
    expect(en[phrase].trim(), phrase).not.toBe("")
    expect(params(en[phrase]), phrase).toEqual(params(phrase))
  }
})

it("英文浏览器、无效偏好和缺失词条回退中文，参数不二次替换", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-US")
  await initLanguage()
  expect(getLanguage()).toBe("zh-CN")
  localStorage.setItem("new-api-chat:language", "fr")
  await initLanguage()
  expect(translate("语言")).toBe("语言")
  expect(formatPhrase("缺少{n}", undefined, { n: 2 })).toBe("缺少2")
  await setLanguage("en")
  expect(translate("{label}，{value}", { label: "{value}", value: "原文" })).toBe("{value}, 原文")
  expect(document.documentElement.lang).toBe("en")
  await initLanguage()
  expect(translate("设置")).toBe("Settings")
  window.dispatchEvent(new StorageEvent("storage", { key: "new-api-chat:language", newValue: "zh-CN" }))
  expect(document.documentElement.lang).toBe("zh-CN")
})

it("禁用存储时只在当前页切换", async () => {
  const fail = () => { throw new DOMException("Blocked") }
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(fail)
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(fail)
  await initLanguage()
  await setLanguage("en")
  expect(translate("语言")).toBe("Language")
  await initLanguage()
  expect(translate("语言")).toBe("语言")
})
