import { lazy, type ComponentType } from "react"
import { Missing } from "@/components/layout/crash"

const online = () => new Promise<void>(resolve => window.addEventListener("online", () => resolve(), { once: true }))

/** 取按需模块。断网时等联网再取，偶然失败重试两次。 */
export async function loadPart<T>(load: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await load()
    } catch (err) {
      if (navigator.onLine === false) {
        await online()
        tries = 0
      } else if (tries === 3) throw err
      else await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }
}

/** 按需加载的界面。站点升级后旧文件已不存在，取不到时提示刷新，不让整页白屏。 */
// oxlint-disable-next-line typescript/no-explicit-any
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => loadPart(load).catch(() => ({ default: Missing as unknown as T })))
}
