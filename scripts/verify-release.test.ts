import { readFileSync } from "node:fs"
import { parse } from "yaml"
import { expect, test } from "vitest"
import { checkInitialScripts, checkLazyModules } from "./verify-build.ts"

const required = [
  ...["katex", "shiki", "react-shiki", "beautiful-mermaid", "pdfjs-dist", "mammoth", "jszip", "parse5"]
    .map(lib => `D:/app/node_modules/${lib}/dist/browser.js`),
  "D:/app/src/i18n/en.ts", "D:/app/src/i18n/en-more.ts", "D:/app/src/runtime/tasks/engine.ts", "D:/app/src/features/artifacts/workspace.tsx",
  "D:/app/src/features/artifacts/code/review.tsx", "D:/app/src/features/artifacts/code/preview.ts",
  "D:/app/src/features/search/index.ts", "D:/app/src/lib/memories.ts", "D:/app/src/features/memory/store.ts",
  "D:/app/src/features/memory/settings.tsx", "D:/app/src/components/assistant-ui/elements/chart-block.tsx",
  "D:/app/src/features/attachments/pdf.ts", "D:/app/src/features/artifacts/pdf.ts",
  "D:/app/src/components/layout/side-panel/index.tsx", "D:/app/src/features/pages/editor.tsx",
  "D:/app/src/features/share/offline.ts", "D:/app/src/features/usage/settings.tsx",
  "D:/app/src/features/schedule/run.ts", "D:/app/src/features/schedule/settings.tsx",
  "D:/app/src/features/runner/run.ts", "D:/app/src/features/runner/worker.ts",
  "D:/app/src/features/auth/oauth-exchange.ts", "D:/app/src/features/auth/oauth-probe.ts",
  "D:/app/src/features/attachments/text.ts", "D:/app/src/features/attachments/image.ts",
  ...["generate", "package", "word", "presentation", "workbook"].map(part => `D:/app/src/features/artifacts/office/${part}.ts`),
]
const lazy = { fileName: "on-demand.js", moduleIds: required }
const chunks = [
  { fileName: "app.js", imports: ["vendor.js"], isEntry: true, code: "import './vendor.js'", moduleIds: ["src/main.tsx"] },
  { fileName: "vendor.js", imports: ["shared.js"], isEntry: false, code: "import './shared.js'", moduleIds: ["src/app/App.tsx"] },
  { fileName: "shared.js", imports: [], isEntry: false, code: "export const id = 1", moduleIds: ["src/lib/types.ts"] },
]
const { initial, english } = checkInitialScripts(chunks)

test("构建必须包含英文词表、任务、工作区、预览和各格式导出，均可独立于首屏加载", () => {
  expect(() => checkLazyModules([...chunks, lazy], initial, english)).not.toThrow()
  expect(() => checkLazyModules(chunks, initial, english)).toThrow(/未找到.*jszip.*parse5.*en\.ts.*workspace.*presentation/)
})

test.each([...required, "D:/app/node_modules/pyodide/pyodide.mjs"])("即使另有按需副本，首屏间接打入 %s 也会拒绝", source => {
  const duplicated = { ...chunks[2], moduleIds: [source.replaceAll("/", "\\") + "?commonjs-proxy"] }
  expect(() => checkLazyModules([lazy, ...chunks.slice(0, 2), duplicated], initial, english)).toThrow(/被打进首屏文件 shared.js/)
})

test("部署保留可指定镜像的单服务和静态资源回退边界", () => {
  const { services } = parse(readFileSync("docker-compose.yml", "utf8"))
  expect(Object.keys(services)).toEqual(["new-chat"])
  expect(services["new-chat"].image).toContain("${NEW_CHAT_IMAGE:-")
  const nginx = readFileSync("deploy/nginx.conf", "utf8")
  expect(nginx).toContain("frame-src 'self'")
  expect(nginx).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(nginx).toMatch(/application\/wasm\s+wasm;/)
  expect(nginx).toContain("worker-src 'self';")
  expect(nginx).not.toContain("'unsafe-eval'")
  expect(nginx).not.toContain("proxy_pass")
  for (const location of ["= /index.html", "= /config.json", "^~ /assets/", "^~ /pyodide/"]) {
    expect(nginx.split("location " + location + " {")[1]?.split("}")[0].trim()).toBe("try_files $uri =404;")
  }
  expect(nginx).toContain("try_files $uri /index.html;")
})

test.each(["features/search/index.ts", "lib/memories.ts", "features/memory/store.ts"])(
  "英文首屏只允许词表，间接静态带入 %s 时拒绝构建", source => {
    const english = { ...chunks[1], fileName: "en.js", imports: ["shared.js", "locale.js"], moduleIds: ["D:/app/src/i18n/en.ts"] }
    const helper = { ...chunks[1], fileName: "locale.js", imports: ["shared.js", "extra.js"], moduleIds: ["D:/app/src/i18n/shared.ts"] }
    const extra = { ...chunks[2], fileName: "extra.js", moduleIds: ["D:/app/src/" + source] }
    const output = [...chunks, english, helper, extra]
    const first = checkInitialScripts(output)
    expect(first.englishBytes).toBeLessThan(450_000)
    expect(() => checkLazyModules([...output, lazy], first.initial, first.english)).toThrow(/被打进首屏文件 extra.js/)
    extra.moduleIds = ["D:/app/src/i18n/locales.ts"]
    expect(() => checkLazyModules([...output, lazy], first.initial, first.english)).not.toThrow()
  },
)
