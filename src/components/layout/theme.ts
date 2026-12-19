import { useLayoutEffect, useSyncExternalStore } from "react"

export type Theme = "system" | "light" | "dark"

const key = "new-api-chat:theme"
const eventName = "new-api-chat:theme-change"
const media = "(prefers-color-scheme: dark)"

function getTheme(): Theme {
  const saved = localStorage.getItem(key)
  return saved === "dark" || saved === "light" ? saved : "system"
}

export function setTheme(theme: Theme) {
  localStorage.setItem(key, theme)
  window.dispatchEvent(new Event(eventName))
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener)
  window.addEventListener(eventName, listener)
  return () => {
    window.removeEventListener("storage", listener)
    window.removeEventListener(eventName, listener)
  }
}

function subscribeSystem(listener: () => void) {
  const query = window.matchMedia(media)
  query.addEventListener("change", listener)
  return () => query.removeEventListener("change", listener)
}

export function useThemePreference() {
  return useSyncExternalStore(subscribe, getTheme)
}

export function useTheme() {
  const theme = useThemePreference()
  const prefersDark = useSyncExternalStore(subscribeSystem, () => window.matchMedia(media).matches)
  const dark = theme === "dark" || (theme === "system" && prefersDark)
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
    document.documentElement.style.colorScheme = dark ? "dark" : "light"
  }, [dark])
  return { theme, dark }
}
