import { WebSpeechDictationAdapter, WebSpeechSynthesisAdapter } from "@assistant-ui/react"
import type { site } from "@/config/site"

export function createSpeechAdapters({ dictation, readAloud }: typeof site.features) {
  const canDictate = dictation && WebSpeechDictationAdapter.isSupported()
  const canSpeak = readAloud && typeof window.SpeechSynthesisUtterance === "function" &&
    typeof window.speechSynthesis?.speak === "function" && typeof window.speechSynthesis?.cancel === "function"
  return {
    ...(canDictate && { dictation: new WebSpeechDictationAdapter({ language: "zh-CN" }) }),
    ...(canSpeak && { speech: new WebSpeechSynthesisAdapter() }),
  }
}
