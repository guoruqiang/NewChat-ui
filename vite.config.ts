import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import packageInfo from "./package.json" with { type: "json" }
import { devConfig } from "./scripts/dev-config.ts"
import { verifyBuild } from "./scripts/verify-build.ts"

export default defineConfig({
  envDir: false,
  // Keep Vite's default exclusions and block the private development file.
  server: { fs: { deny: [
    ".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "config.yml",
  ] } },
  define: { __APP_VERSION__: JSON.stringify(packageInfo.version) },
  plugins: [react(), tailwindcss(), verifyBuild, devConfig],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  build: {
    // 小号 KaTeX 字体也从本站加载，避免触发 font-src 'self' 对内联字体的限制。
    assetsInlineLimit: (file) => /\.(?:woff2?|ttf)$/i.test(file) ? false : undefined,
  },
  test: {
    // Windows 下 Vitest 会把盘符转成大写，Node 却按 URL 区分大小写。
    // 只让测试里的 vitest 入口沿用工作目录的盘符，避免加载第二份运行器。
    alias: process.platform === "win32" ? [{
      find: /^vitest$/,
      replacement: path.resolve(path.relative(process.cwd(), fileURLToPath(import.meta.resolve("vitest")))),
    }] : undefined,
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
    unstubGlobals: true,
  },
})
