import { readFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { expect, test } from "vitest"
import { checkInitialScripts, checkSourceModuleIds, verifyBuild } from "./verify-build.ts"

test("同一源码文件在构建中有大小写不同的路径时失败，精确重复或依赖包中的文件不受影响", () => {
  const src = "D:/app/src"
  const site = "D:/app/src/config/site.ts"
  const first = { moduleIds: [site, "D:/app/node_modules/lib/src/index.js"] }
  const shared = { moduleIds: [site, "d:/app/node_modules/lib/src/index.js"] }
  expect(() => checkSourceModuleIds([first, shared], src)).not.toThrow()
  expect(() => checkSourceModuleIds([first, { moduleIds: ["d:/app/src/config/site.ts"] }], src))
    .toThrow("D:/app/src/config/site.ts、d:/app/src/config/site.ts")
  expect(() => checkSourceModuleIds([{ moduleIds: [site, "D:\\app\\src\\Config\\site.ts"] }], src))
    .toThrow(/Config/)
})

function script(fileName: string, imports: string[] = [], isEntry = false, code = fileName) {
  return { fileName, imports, isEntry, code }
}

test("首屏按文件压缩并包含所有入口及间接依赖，循环和共享引用只算一次，忽略按需文件", () => {
  const chunks = [
    script("main.js", ["app.js"], true),
    script("second.js", ["shared.js"], true),
    script("app.js", ["shared.js", "main.js"]),
    script("shared.js", [], false, "共享代码"),
  ]
  const lazy = script("lazy.js", ["shared.js"])
  const { initial, bytes } = checkInitialScripts([...chunks, lazy])
  expect(initial).toEqual(new Set(chunks.map((file) => file.fileName)))
  expect(bytes).toBe(chunks.reduce((sum, file) => sum + gzipSync(file.code).byteLength, 0))
})

test("没有入口时拒绝通过", () => {
  expect(() => checkInitialScripts([script("lazy.js")])).toThrow("未找到入口")
})

test("入口和静态依赖各自未超限，gzip 合计超过 450 kB 也会失败", () => {
  const code = Array.from({ length: 140_000 }, (_, i) => i.toString(36)).join(",")
  const bytes = gzipSync(code).byteLength
  expect(bytes).toBeLessThan(450_000)
  expect(bytes * 2).toBeGreaterThan(450_000)
  expect(() => checkInitialScripts([
    script("main.js", ["shared.js"], true, code),
    script("shared.js", [], false, code),
  ])).toThrow(/首屏 JS 超标.*450000.*main.js.*shared.js/)
})

test("本机开发只提供五个原版文件，固定启动脚本不引入页面依赖", async () => {
  type Handler = (req: object, res: object, next: (error?: Error) => void) => void
  const routes = new Map<string, Handler>()
  const hook = verifyBuild.configureServer!
  Reflect.apply(typeof hook === "function" ? hook : hook.handler, {}, [{
    middlewares: { use: (path: string, handle: Handler) => routes.set(path, handle) },
  }])
  function get(route: string, url: string) {
    return new Promise<{ type: string; body: Buffer | string } | undefined>((resolve, reject) => {
      routes.get(route)!({ url }, {
        writeHead: (status: number, headers: Record<string, string>) => {
          expect(status).toBe(200)
          return { end: (body: Buffer | string) => resolve({ type: headers["Content-Type"], body }) }
        },
      }, error => error ? reject(error) : resolve(undefined))
    })
  }
  for (const name of ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) {
    const response = await get("/pyodide", "/" + name)
    expect(readFileSync("node_modules/pyodide/" + name).equals(response!.body as Buffer)).toBe(true)
    if (name.endsWith(".wasm")) expect(response!.type).toBe("application/wasm")
  }
  expect(await get("/pyodide", "/package.json")).toBeUndefined()
  expect(await get("/pyodide", "/../package.json")).toBeUndefined()
  const worker = await get("/runner-worker.js", "/")
  expect(worker!.body).toContain("self.onmessage")
  expect(worker!.body).not.toMatch(/@vite\/|__vite__injectQuery|import type|from "pyodide"/)
})
