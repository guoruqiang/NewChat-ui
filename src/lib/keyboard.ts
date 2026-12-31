/** 触屏上，程序移动焦点会弹出键盘，挡住正在显示的内容。等焦点落定后收起，keep 返回 true 时保留。 */
export function hideKeyboard(keep?: () => boolean) {
  if (!window.matchMedia("(pointer: coarse)").matches) return
  const frame = requestAnimationFrame(() => {
    const input = document.activeElement
    if (!keep?.() && input instanceof HTMLElement && input.matches("[data-chat-input]")) input.blur()
  })
  return () => cancelAnimationFrame(frame)
}
