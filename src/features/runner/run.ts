import { cleanResult, type Language, type RunResult } from "./result"
import { redactCredentials } from "@/runtime/tasks/redact"
import { ApiError } from "@/lib/types"
import { getSession } from "@/lib/api/session"
import { responseError } from "@/lib/api/errors"
import { featureEnabled } from "@/lib/chat-options"
import scriptURL from "./worker.ts?worker&url"
import { anySignal } from "@/lib/compat"

const files = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]

export async function run(language: Language, code: string, { timeoutMs = 30_000, signal }: {
  timeoutMs?: number; signal?: AbortSignal
} = {}): Promise<RunResult> {
  signal?.throwIfAborted()
  const key = getSession()?.apiKey
  if (!featureEnabled("runCode")) throw new ApiError("server", "已停用")
  if (code.includes("[已隐藏]") || code !== redactCredentials(code, key)) throw new ApiError("server", "代码包含凭据，未运行。")
  const start = performance.now()
  const frame = document.createElement("iframe")
  frame.setAttribute("sandbox", "allow-scripts")
  frame.setAttribute("credentialless", "")
  frame.hidden = true
  frame.referrerPolicy = "no-referrer"
  frame.src = "/runner.html"
  const { port1, port2 } = new MessageChannel()
  const controller = new AbortController()
  const stop = signal ? anySignal([signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const loaded = new Promise<void>(resolve => { frame.onload = () => resolve() })
    document.body.append(frame)
    const read = async (url: string) => {
      const response = await fetch(url, { signal: stop, credentials: "omit", redirect: "error", mode: "same-origin" })
      if (!response.ok) throw await responseError(response)
      return response
    }
    const result = await new Promise<Omit<RunResult, "ms">>((resolve, reject) => {
      stop.addEventListener("abort", () => reject(stop.reason), { once: true })
      port1.onmessage = ({ data }) => data ? resolve(data) : reject(new ApiError("server", "运行环境加载失败。"))
      const worker = import.meta.env.DEV ? "/runner-worker.js" : scriptURL
      Promise.all([
        read(worker).then(r => r.text()),
        Promise.all(language === "python" ? files.map(name => read("/pyodide/" + name).then(r => r.arrayBuffer())) : []),
        loaded,
      ]).then(([script, buffers]) => {
        stop.throwIfAborted()
        frame.contentWindow!.postMessage({ script }, "*", [port2])
        port1.postMessage({ buffers, code }, buffers)
      }).catch(reject)
    })
    return cleanResult({ ...result, ms: Math.round(performance.now() - start) }, key)
  } catch (error) {
    signal?.throwIfAborted()
    if (!controller.signal.aborted) throw error
    return { stdout: "", stderr: "", exitCode: null, ms: Math.round(performance.now() - start), reason: "timeout", truncated: false }
  } finally {
    clearTimeout(timer)
    controller.abort()
    port1.postMessage(null)
    port1.close()
    frame.remove()
  }
}
