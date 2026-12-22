import { parse } from "@/runtime/tasks/plan"
import { redactCredentials } from "@/runtime/tasks/redact"

export type Language = "python" | "javascript" | "js"
export type RunResult = {
  stdout: string; stderr: string; exitCode: number | null; ms: number; truncated: boolean; reason?: "timeout"
}

// 直接查找敏感字段，不让外层字符串吞掉内嵌的 JSON。值可能在结束引号前被截断。
export function maskCredentials(text: string, key?: string) {
  return redactCredentials(text, key).replace(
    /((?<![\w-])(?:api[-_]?key|(?:access|refresh|id)[-_]?token|token|authorization|password)["']?\s*[:=]\s*)(["'`])(?:\\.|(?!\2)[^\\\r\n])+/gi,
    "$1$2[已隐藏]")
}

export function cleanResult(result: RunResult, key?: string) {
  // 脱敏占位符和无效字节的替换字符都可能让解码后的文本变长。
  let { truncated } = result
  function clean(text: string) {
    const safe = maskCredentials(text, key)
    const bytes = new TextEncoder().encode(safe)
    if (bytes.length <= 65536) return safe
    truncated = true
    return new TextDecoder().decode(bytes.subarray(0, 65536), { stream: true })
  }
  return { ...result, stdout: clean(result.stdout), stderr: clean(result.stderr), truncated }
}

// 旧记录和导入的工具输出均为任意字符串。只还原可读字段，不恢复执行权限。
export function readResult(raw: string, key?: string): RunResult | undefined {
  const value = parse(raw)
  if (!value) return
  const { stdout, stderr, exitCode, ms, truncated, reason } = value
  if (typeof stdout !== "string" || typeof stderr !== "string" || typeof truncated !== "boolean" ||
      typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0 ||
      exitCode !== null && (typeof exitCode !== "number" || !Number.isSafeInteger(exitCode)) ||
      reason !== (exitCode === null ? "timeout" : undefined)) return
  const encoder = new TextEncoder()
  if ([stdout, stderr].some(s => s.length > 65536 || encoder.encode(s).length > 65536)) return
  return cleanResult({ stdout, stderr, exitCode, ms, truncated, reason: exitCode === null ? "timeout" : undefined }, key)
}
