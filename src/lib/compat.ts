// 构建目标只转换语法，不补齐接口。iOS 16.4 与 Safari 17.3 以下缺少下列静态方法。

// URL.canParse 需要 Safari 17。无法解析时返回 undefined。
export function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

// AbortSignal.any 需要 Safari 17.4。任一信号中止时合并信号随之中止，并沿用其原因。
export function anySignal(signals: AbortSignal[]): AbortSignal {
  // oxlint-disable-next-line no-restricted-properties
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals)
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true, signal: controller.signal })
  }
  return controller.signal
}
