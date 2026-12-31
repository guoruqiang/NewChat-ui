import path from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import packageInfo from "./package.json" with { type: "json" }
import { devConfig } from "./scripts/dev-config.ts"
import { verifyBuild } from "./scripts/verify-build.ts"

export default defineConfig({
  envDir: false,
  // Keep Vite's default exclusions and block the private development file.
  server: { watch: { ignored: ["**/server/target/**"] }, fs: { deny: [
    ".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "config.yml",
  ] } },
  define: { __APP_VERSION__: JSON.stringify(packageInfo.version) },
  plugins: [react(), tailwindcss(), verifyBuild, devConfig],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  build: {
    // 小号 KaTeX 字体也从本站加载，避免触发 font-src 'self' 对内联字体的限制。
    assetsInlineLimit: (file) => /\.(?:woff2?|ttf)$/i.test(file) ? false : undefined,
  },
})
