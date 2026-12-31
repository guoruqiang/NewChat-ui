import { Component, type ReactNode } from "react"
import { translate } from "@/i18n"
import { redactApiKey } from "@/lib/api/errors"

function Reload({ children }: { children: ReactNode }) {
  return <>
    <p className="wrap-anywhere">{children}</p>
    <button type="button" className="hover:bg-muted shrink-0 rounded-full border px-3 py-1.5" onClick={() => location.reload()}>
      {translate("刷新网页")}
    </button>
  </>
}

/** 按需模块取不到时的提示。 */
export function Missing() {
  return <div role="alert" className="bg-background fixed inset-x-0 top-14 z-50 mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-3 rounded-2xl border px-4 py-2 text-sm shadow-lg">
    <Reload>{translate("部分网页文件没有加载成功，网站可能已更新。")}</Reload>
  </div>
}

/** 界面出错时的最后一道提示。 */
export class Crash extends Component<{ children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {}
  static getDerivedStateFromError(error: unknown) { return { error } }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return <div role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center text-sm">
      <Reload>{translate("页面出错了。对话保存在本机，刷新后可以继续。")}</Reload>
      {error instanceof Error && <p className="text-muted-foreground wrap-anywhere text-xs">{redactApiKey(error.message)}</p>}
    </div>
  }
}
