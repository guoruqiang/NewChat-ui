import { useT } from "@/i18n"
import type { RunResult } from "./result"

// 按需模块离线时原代码仍由高亮器或文件审查区展示。已有结果退回纯文本。
export function unavailable() {
  return { default: function RunnerUnavailable(props: { result: RunResult } | { code: string }) {
    const t = useT()
    const result = "result" in props && props.result
    return <div className="text-muted-foreground px-3 py-2 text-xs" role="alert">
      {t("运行组件加载失败。")}
      {result && <>
        <p>{result.exitCode === null ? t("运行超时") : t("退出码 {code}", { code: result.exitCode })} · {result.ms}ms
          {result.truncated && " · " + t("输出已截断")}</p>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere">
          {[result.stdout, result.stderr].filter(Boolean).join("\n") || t("无输出")}
        </pre>
      </>}
    </div>
  } }
}
