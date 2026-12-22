import { vi } from "vitest"

// 模拟 iOS 16.4 与 Safari 17.3：缺少 URL.canParse 和 AbortSignal.any，其余接口照常可用。
export function legacyBrowser() {
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { canParse: undefined }))
  vi.stubGlobal("AbortSignal", Object.assign(class extends AbortSignal {}, {
    any: undefined, timeout: AbortSignal.timeout.bind(AbortSignal), abort: AbortSignal.abort.bind(AbortSignal),
  }))
}
