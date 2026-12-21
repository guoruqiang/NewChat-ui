import { getLanguage } from "@/i18n"
import { WebSpeechDictationAdapter, WebSpeechSynthesisAdapter } from "@assistant-ui/react"
import type { site } from "@/config/site"

class LocalizedDictation extends WebSpeechDictationAdapter {
  override listen() {
    return new WebSpeechDictationAdapter({ language: getLanguage() === "en" ? "en-US" : "zh-CN" }).listen()
  }
}

export function createSpeechAdapters({ dictation, readAloud }: Pick<typeof site.features, "dictation" | "voiceMode" | "readAloud">) {
  const canDictate = dictation && WebSpeechDictationAdapter.isSupported()
  const canSpeak = readAloud && typeof window.SpeechSynthesisUtterance === "function" &&
    typeof window.speechSynthesis?.speak === "function" && typeof window.speechSynthesis?.cancel === "function"
  return {
    ...(canDictate && { dictation: new LocalizedDictation() }),
    ...(canSpeak && { speech: new WebSpeechSynthesisAdapter() }),
  }
}
