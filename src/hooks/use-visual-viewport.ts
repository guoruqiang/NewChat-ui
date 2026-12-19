import { useLayoutEffect } from "react"

// 部分手机只缩小 visualViewport，布局视口与 dvh 仍保持原高。
export function useVisualViewport() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const mobile = window.matchMedia("(max-width: 767px), (pointer: coarse)")
    function reset() {
      root.style.removeProperty("--visible-height")
      root.style.removeProperty("--visible-top")
    }
    function sync() {
      if (!viewport || !mobile.matches || viewport.scale !== 1 || viewport.height >= window.innerHeight) {
        reset()
        return
      }
      root.style.setProperty("--visible-height", viewport.height + "px")
      root.style.setProperty("--visible-top", viewport.offsetTop + "px")
    }
    sync()
    viewport.addEventListener("resize", sync)
    viewport.addEventListener("scroll", sync)
    window.addEventListener("resize", sync)
    return () => {
      viewport.removeEventListener("resize", sync)
      viewport.removeEventListener("scroll", sync)
      window.removeEventListener("resize", sync)
      reset()
    }
  }, [])
}
