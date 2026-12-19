import path from "node:path"
import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import packageInfo from "./package.json" with { type: "json" }
import { devEnv } from "./scripts/dev-env.ts"
import { verifyBuild } from "./scripts/verify-build.ts"

export default defineConfig(({ command, mode, isPreview }) => ({
  // 仅开发服务器使用本机配置，测试、构建、预览均跳过环境文件。
  envDir: command === "serve" && mode === "development" && !isPreview ? import.meta.dirname : false,
  define: { __APP_VERSION__: JSON.stringify(packageInfo.version) },
  plugins: [react(), tailwindcss(), verifyBuild, devEnv],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  build: {
    // 小号 KaTeX 字体也从本站加载，避免触发 font-src 'self' 对内联字体的限制。
    assetsInlineLimit: (file) => /\.(?:woff2?|ttf)$/i.test(file) ? false : undefined,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
    unstubGlobals: true,
  },
}))
