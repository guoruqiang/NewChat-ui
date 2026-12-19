import { WebSpeechDictationAdapter, WebSpeechSynthesisAdapter } from "@assistant-ui/react"
import { expect, test, vi } from "vitest"
import { createSpeechAdapters } from "./speech"

const disabled = { dictation: false, voiceMode: false, readAloud: false }

test("关闭时不探测语音服务，也不注册适配器，语音模式单独开启时仍不接后端", () => {
  const supported = vi.spyOn(WebSpeechDictationAdapter, "isSupported")
  vi.stubGlobal("SpeechSynthesisUtterance", class {})
  vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn() })
  expect(createSpeechAdapters(disabled)).toEqual({})
  expect(createSpeechAdapters({ ...disabled, voiceMode: true })).toEqual({})
  expect(supported).not.toHaveBeenCalled()
})

test("只为开启且浏览器支持的功能注册 assistant-ui 内置适配器", () => {
  vi.stubGlobal("SpeechRecognition", undefined)
  vi.stubGlobal("webkitSpeechRecognition", undefined)
  vi.stubGlobal("speechSynthesis", undefined)
  vi.stubGlobal("SpeechSynthesisUtterance", undefined)
  const enabled = { dictation: true, readAloud: true, voiceMode: true }
  expect(createSpeechAdapters(enabled)).toEqual({})
  vi.stubGlobal("webkitSpeechRecognition", class {})
  vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn() })
  expect(createSpeechAdapters(enabled)).toEqual({ dictation: expect.any(WebSpeechDictationAdapter) })
  vi.stubGlobal("SpeechSynthesisUtterance", class {})
  expect(createSpeechAdapters({ ...disabled, readAloud: true }))
    .toEqual({ speech: expect.any(WebSpeechSynthesisAdapter) })
  expect(createSpeechAdapters(enabled)).toEqual({
    speech: expect.any(WebSpeechSynthesisAdapter),
    dictation: expect.any(WebSpeechDictationAdapter),
  })
})
