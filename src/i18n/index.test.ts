import { afterEach, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import base from "./en"
import moreEnglish from "./en-more"
import { zhCN } from "./zh-CN"
import { formatPhrase, getLanguage, initLanguage, setLanguage, translate } from "."

const en = { ...base, ...moreEnglish }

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

it("后端给出的说明逐句有英文", () => {
  const source = ["error", "jobs", "api", "dav"].map(name => readFileSync("server/src/" + name + ".rs", "utf8")).join("\n")
  const messages = [...source.matchAll(/(?:\d{3}, "\w+", |Failure::new\(Code::\w+, )"([^"]+)"/g)].map(match => match[1])
  expect(messages.length).toBeGreaterThan(12)
  for (const sentence of messages.flatMap(text => text.split(/(?<=。)/))) expect(en, sentence).toHaveProperty([sentence])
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

it("同一运行时每次听写使用当时的语言，不重置适配器", async () => {
  const { createSpeechAdapters } = await import("@/app/speech")
  const languages: string[] = []
  vi.stubGlobal("SpeechRecognition", class extends EventTarget {
    lang = ""
    start() { languages.push(this.lang) }
    abort() {}
  })
  const speech = createSpeechAdapters({ dictation: true, readAloud: false, voiceMode: false })
  speech.dictation!.listen().cancel()
  await setLanguage("en")
  speech.dictation!.listen().cancel()
  expect(languages).toEqual(["zh-CN", "en-US"])
})

it("译文只作用于本地提示，保留服务端说明、旧活动和上传文件原参数", async () => {
  const { activity, notice } = await import("./notices")
  const { limitMessage } = await import("./files")
  await setLanguage("en")
  expect(notice("请求太频繁，请稍后再试。HTTP 429 取消")).toBe("Too many requests. Try again later. HTTP 429 取消")
  expect(activity("计算器 · 12")).toBe("Calculator · 12")
  expect(activity("该分工未提供检索来源。")).toBe("This subtask provided no search sources.")
  expect(activity("请逐章提供成功的检索或分工编号。")).toBe("Provide a successful search or subtask ID for each chapter.")
  expect(activity("同一检索结果不能重复用于不同章节。")).toBe("Each chapter needs a distinct search result.")
  expect(activity("请保留已完成章节及其检索依据。")).toBe("Keep completed chapters and their search evidence.")
  expect(activity("子任务已停止。")).toBe("Subtask stopped.")
  expect(activity("HTTP 400 子任务已停止。")).toBe("HTTP 400 子任务已停止。")
  expect(activity("自带搜索失败：HTTP 200 上游")).toBe("Built-in search failed: HTTP 200 上游")
  expect(limitMessage({ code: "storage", max: "2 MB", size: "2 MB", used: "1 MB" })).toContain("1 MB is used")
  expect(limitMessage({ code: "message", max: "2 MB", size: "2 MB", used: "1 MB" }, false)).toContain("已添加 1 MB")
})

it("切换英文时，两份词表都加载完才标记页面语言", async () => {
  vi.resetModules()
  let release!: () => void
  const loading = new Promise<void>(resolve => { release = resolve })
  vi.doMock("./en-more", async original => {
    await loading
    return original()
  })
  try {
    const i18n = await import(".")
    await i18n.initLanguage()
    const switched = i18n.setLanguage("en")
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(document.documentElement.lang).toBe("zh-CN")
    release()
    await switched
    expect(document.documentElement.lang).toBe("en")
  } finally {
    release()
    vi.doUnmock("./en-more")
    vi.resetModules()
  }
})
