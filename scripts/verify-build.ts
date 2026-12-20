import path from "node:path"
import { gzipSync } from "node:zlib"
import type { Plugin, Rolldown } from "vite"
import { readPublicConfig } from "./public-config.ts"

const libraries = ["katex", "shiki", "react-shiki", "beautiful-mermaid", "pdfjs-dist", "mammoth", "jszip", "parse5"]
const limit = 450_000 // 与 Vite 体积报告一致，1 kB = 1000 字节。
type Script = Pick<Rolldown.OutputChunk, "fileName" | "code" | "isEntry" | "imports">

// 路径大小写不同时，打包器会为同一个文件创建两个独立的模块实例。
export function checkSourceModuleIds(chunks: Pick<Rolldown.OutputChunk, "moduleIds">[], srcDir: string) {
  const prefix = srcDir.replaceAll("\\", "/").toLowerCase() + "/"
  const seen = new Map<string, string>()
  for (const chunk of chunks) {
    for (const id of chunk.moduleIds) {
      const key = id.replaceAll("\\", "/").toLowerCase()
      if (!key.startsWith(prefix)) continue
      const previous = seen.get(key)
      if (previous && previous !== id) throw new Error(`同一源码文件存在两种路径写法：${previous}、${id}。`)
      seen.set(key, id)
    }
  }
}

export function checkInitialScripts(chunks: Script[]) {
  const byName = new Map(chunks.map((file) => [file.fileName, file]))
  const initial = new Set<string>()
  let bytes = 0

  // 浏览器按文件下载。只沿静态依赖递归，共用脚本只计一次，各文件单独压缩。
  function visit(file: Script) {
    if (initial.has(file.fileName)) return
    initial.add(file.fileName)
    bytes += gzipSync(file.code).byteLength
    for (const name of file.imports) {
      const dependency = byName.get(name)
      if (dependency) visit(dependency)
    }
  }
  for (const entry of chunks) if (entry.isEntry) visit(entry)
  if (!initial.size) throw new Error("构建结果中未找到入口。")
  if (bytes > limit) {
    throw new Error(`首屏 JS 超标，gzip 后为 ${bytes} 字节，上限 ${limit} 字节。涉及 ${[...initial].join("、")}`)
  }
  return { initial, bytes }
}

// 模块路径不依赖构建产物的文件名。检查入口和所有间接静态依赖，也检查功能模块确实参与了本次构建。
const features = [
  "i18n/en.ts", "runtime/tasks/engine.ts", "features/artifacts/workspace.tsx",
  "features/artifacts/code/review.tsx", "features/artifacts/code/preview.ts",
  ...["generate", "package", "word", "presentation", "workbook"].map(part => "features/artifacts/office/" + part + ".ts"),
]

export function checkLazyModules(chunks: Pick<Rolldown.OutputChunk, "fileName" | "moduleIds">[], initial: ReadonlySet<string>) {
  const expected = [
    ...libraries.map(library => "node_modules/" + library + "/"),
    ...features.map(feature => "src/" + feature),
  ]
  const missing = new Set(expected)
  for (const chunk of chunks) {
    for (const id of chunk.moduleIds) {
      const name = id.replaceAll("\\", "/")
      for (const pattern of expected) {
        if (!name.includes(pattern)) continue
        missing.delete(pattern)
        if (initial.has(chunk.fileName)) throw new Error(`${pattern} 被打进首屏文件 ${chunk.fileName}。`)
      }
    }
  }
  if (missing.size) throw new Error(`构建结果中未找到 ${[...missing].join("、")}。`)
}

// 同时检查模块清单，防止按需加载的库被内联进入口或公共依赖。
export const verifyBuild: Plugin = {
  name: "verify-content-build",
  apply: "build",
  enforce: "post",
  buildStart() {
    readPublicConfig(path.resolve(import.meta.dirname, "../public/config.json"))
  },
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      const chunks = Object.values(bundle).filter((file) => file.type === "chunk")
      checkSourceModuleIds(chunks, path.resolve(import.meta.dirname, "../src"))
      const { initial, bytes } = checkInitialScripts(chunks)
      this.info(`首屏 JS gzip 后 ${(bytes / 1000).toFixed(2)} kB，上限 ${limit / 1000} kB。`)
      checkLazyModules(chunks, initial)
    },
  },
}
