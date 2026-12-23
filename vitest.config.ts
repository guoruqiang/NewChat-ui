import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig, mergeConfig } from "vitest/config"
import base from "./vite.config.ts"

export default mergeConfig(base, defineConfig({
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
}))
