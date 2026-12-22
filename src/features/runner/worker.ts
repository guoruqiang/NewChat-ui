import type { loadPyodide as load } from "pyodide"

// 每次执行使用全新的 Worker。两路输出分别保留前 64 KiB，超限后仍向 Python 确认写入。
export function stream() {
  const bytes = new Uint8Array(64 * 1024)
  let offset = 0
  return {
    write(data: Uint8Array) {
      if (offset < bytes.length) bytes.set(data.subarray(0, bytes.length - offset), offset)
      offset += data.length
      return data.length
    },
    get truncated() { return offset > bytes.length },
    text() { return new TextDecoder().decode(bytes.subarray(0, offset), { stream: this.truncated }) },
  }
}

// Safari 拒绝在不透明来源的 Worker 中导入 blob: 模块，data: 模块在各浏览器均可用。
const moduleURL = (source: string) => "data:text/javascript;charset=utf-8," + encodeURIComponent(source)
const loadModule = (source: ArrayBuffer) => import(/* @vite-ignore */ moduleURL(new TextDecoder().decode(source)))

function offline(): never { throw new Error("Network access is disabled") }

self.onmessage = async ({ data, ports }: MessageEvent<{ code: string; buffers: ArrayBuffer[] }>) => {
  self.onmessage = null
  const send = ports[0].postMessage.bind(ports[0])
  const stdout = stream(), stderr = stream()
  const encoder = new TextEncoder()
  const log = (target: typeof stdout) => (...args: unknown[]) => {
    // 错误堆栈里的模块地址就是整段代码，换成短名。
    if (!target.truncated) target.write(encoder.encode(args.map(String).join(" ").replaceAll(program, "main.js") + "\n"))
  }
  const { code, buffers } = data
  const program = moduleURL(code)
  let exitCode = 0
  let ready = false
  try {
    let py
    if (buffers.length) {
      const [entry, asm, wasm, stdlib, lock] = buffers
      const { loadPyodide }: { loadPyodide: typeof load } = await loadModule(entry)
      const { default: createPyodideModule } = await loadModule(asm)
      // 仅在初始化期间将发行版的两次二进制读取映射到传入的内容，不调用浏览器网络接口。
      const base = "https://runtime.invalid/"
      self.fetch = async url => {
        if (String(url) === base + "pyodide.asm.wasm") return new Response(wasm, { headers: { "Content-Type": "application/wasm" } })
        if (String(url) === base + "python_stdlib.zip") return new Response(stdlib)
        return offline()
      }
      py = await loadPyodide({
        indexURL: base, packageBaseUrl: base, createPyodideModule,
        lockFileContents: new TextDecoder().decode(lock), env: { PYTHONUNBUFFERED: "1" },
      })
      py.setStdout(stdout)
      py.setStderr(stderr)
    }
    for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "importScripts", "Worker", "SharedWorker"]) {
      Object.defineProperty(self, name, { value: offline })
    }
    console.log = console.info = log(stdout)
    console.warn = console.error = log(stderr)
    ready = true
    if (py) {
      py.globals.set("_source", code)
      exitCode = await py.runPythonAsync(`
import sys, pyodide.http
from pyodide.code import eval_code_async
def _offline(*args, **kwargs):
    raise OSError("Network access is disabled")
pyodide.http.pyfetch = pyodide.http.open_url = _offline
async def _main():
    try:
        await eval_code_async(_source, globals={"__name__": "__main__"}, return_mode="none")
    except SystemExit as exc:
        if exc.code is None: return 0
        if isinstance(exc.code, int): return int(exc.code)
        print(exc.code, file=sys.stderr)
        return 1
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
    return 0
await _main()`)
    } else {
      await import(/* @vite-ignore */ program)
    }
  } catch (error) {
    if (!ready) return send(null)
    exitCode = 1
    log(stderr)(String(error))
  }
  send({ stdout: stdout.text(), stderr: stderr.text(), exitCode, truncated: stdout.truncated || stderr.truncated })
}
