import { useSyncExternalStore } from "react"
import type { Phrase } from "./zh-CN"

export type Language = "zh-CN" | "en"
export type { Phrase }
type Params = Record<string, string | number>
type Slots<T> = T extends `${string}{${infer Name}}${infer Rest}` ? Name | Slots<Rest> : never
type Args<T> = [Slots<T>] extends [never] ? [] : [Record<Slots<T>, string | number>]

const key = "new-api-chat:language"
let language: Language = "zh-CN"
let english: Partial<Record<Phrase, string>> | undefined
let changeId = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const getLanguage = () => language
let version = 0
let more: Promise<void> | undefined
function notify() {
  version++
  listeners.forEach(listener => listener())
}
export function useLanguage() {
  useSyncExternalStore(subscribe, () => version)
  return language
}

// 冷启动只取首屏词表。首次操作时预取其它面板的词条，切换语言时等两份都齐。
function loadMore() {
  if (language !== "en") return
  more ??= import("./en-more").then(module => {
    english = { ...english, ...module.default }
    if (language === "en") notify()
  }).catch(() => { more = undefined })
  return more
}

async function apply(value: string | null, persist: boolean) {
  const id = ++changeId
  let next: Language = value === "en" ? "en" : "zh-CN"
  if (next === "en" && !english) {
    try { english = (await import("./en")).default }
    catch { next = "zh-CN" }
  }
  if (id !== changeId) return true
  language = next
  if (persist && next === value) {
    try { localStorage.setItem(key, next) } catch { /* 当前页仍可切换 */ }
  }
  if (next === "en" && (persist || listeners.size)) await loadMore()
  if (id === changeId) {
    // 词表到齐后再标记，避免页面已标为英文而文字还是中文。
    document.documentElement.lang = next
    notify()
  }
  return value !== "en" || next === value
}

function sync(event: StorageEvent) {
  if (event.key === key || event.key === null) void apply(event.newValue, false)
}

export function initLanguage() {
  let saved = null
  try { saved = localStorage.getItem(key) } catch { /* 首次访问及禁用存储时用中文 */ }
  window.addEventListener("storage", sync)
  for (const event of ["pointerdown", "keydown"]) {
    window.addEventListener(event, loadMore, { capture: true, once: true })
  }
  return apply(saved, false)
}

export const setLanguage = (next: Language) => apply(next, true)

// 只对本站定义的界面词条调用。参数按原样一次替换，不二次处理用户内容。
export function formatPhrase(phrase: string, translation?: string, params?: Params) {
  const template = translation || phrase
  return params ? template.replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match)) : template
}

export function translate<T extends Phrase>(phrase: T, ...args: Args<T>) {
  if (language === "en" && !english?.[phrase]) void loadMore()
  return formatPhrase(phrase, language === "en" ? english?.[phrase] : undefined, args[0])
}

export function useT() {
  useLanguage()
  return translate
}

export function number(value: number) {
  return new Intl.NumberFormat(language).format(value)
}

type CountPhrase = Extract<Phrase, `${string}{n}${string}`>
export function countLabel(n: number, one: Phrase, other: CountPhrase) {
  const single = language === "en" && new Intl.PluralRules(language).select(n) === "one"
  return single ? formatPhrase(one, english?.[one]) : translate(other, { n: number(n) })
}

// 只接受应用内部产生的标签或旧记录中的本地提示。用户内容和服务端说明在调用处单独显示。
export function localLabel(value: string) {
  if (language === "en" && !english?.[value as Phrase]) void loadMore()
  return language === "en" && english && Object.hasOwn(english, value) ? english[value as Phrase] || value : value
}
