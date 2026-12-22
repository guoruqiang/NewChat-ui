import type { Session } from "@/lib/types"
import { defineTool } from "./agent-tools"
import { invalid, type Values } from "./plan"
import { publicError } from "./state"

export const runCode = defineTool("run_code",
  "在浏览器的独立断网环境中运行一段 Python 或 JavaScript。只执行 code，不读取本地目录，不能安装依赖。最多 30 秒。返回 stdout、stderr（各限 64 KiB）、truncated、exitCode 和 ms。超时返回 exitCode=null 和 reason=timeout。", {
    language: { type: "string", enum: ["python", "javascript", "js"] }, code: { type: "string" },
  })

export async function executeCode(args: Values, signal: AbortSignal, session: Session) {
  const { language, code } = args
  if (language !== "python" && language !== "javascript" && language !== "js" ||
      typeof code !== "string" || !code.trim() || Object.keys(args).length !== 2) return invalid()
  try {
    const { run } = await import("@/features/runner/run")
    const result = await run(language, code, { signal })
    return { ok: result.exitCode === 0, output: JSON.stringify({ language, ...result }) }
  } catch (error) {
    signal.throwIfAborted()
    return invalid(publicError(error, session))
  }
}
