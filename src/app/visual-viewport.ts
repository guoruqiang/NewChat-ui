// 部分手机只缩小 visualViewport，布局视口与 dvh 仍保持原高。
const viewport = window.visualViewport
const root = document.documentElement
const mobile = window.matchMedia("(max-width: 767px), (pointer: coarse)")
const ios = CSS.supports("-webkit-touch-callout", "none")

function sync() {
  if (!viewport) return
  // 应用外壳占满一屏，页面本身不滚动。iOS 输入文字时会把整页上推，顶部按钮随之移出屏幕。
  if (ios && window.scrollY && viewport.scale === 1) window.scrollTo(0, 0)
  if (!mobile.matches || viewport.scale !== 1 || viewport.height >= window.innerHeight) {
    root.style.removeProperty("--visible-height")
    root.style.removeProperty("--visible-top")
    return
  }
  root.style.setProperty("--visible-height", viewport.height + "px")
  root.style.setProperty("--visible-top", viewport.offsetTop + "px")
}

sync()
viewport?.addEventListener("resize", sync)
viewport?.addEventListener("scroll", sync)
window.addEventListener("resize", sync)

// 键盘展开时切到后台，iOS Safari 回来后多报约 100 像素的可视高度，键盘工具条盖住发送按钮，再点输入框也不恢复。
// 切走时收起键盘，下次点输入框会重新测量，草稿保留。
if (ios) document.addEventListener("visibilitychange", () => {
  const field = document.activeElement
  if (document.visibilityState === "hidden" && field instanceof HTMLElement && field.matches("input, textarea, [contenteditable]")) field.blur()
})
