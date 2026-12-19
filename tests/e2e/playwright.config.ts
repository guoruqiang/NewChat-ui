import { defineConfig } from "@playwright/test"

const baseURL = "http://127.0.0.1:4187"

export default defineConfig({
  testDir: ".",
  projects: [
    { name: "ui", testMatch: ["layout.spec.ts", "messages.spec.ts", "workspace.spec.ts", "settings.spec.ts", "tools.spec.ts", "files.spec.ts", "images.spec.ts", "documents.spec.ts"], outputDir: "../../test-results/ui" },
    { name: "content", testMatch: "content.spec.ts", outputDir: "../../test-results/content" },
  ],
  workers: 2,
  use: {
    baseURL,
    channel: process.env.PW_CHANNEL || (process.platform === "win32" ? "chrome" : undefined),
    colorScheme: "light",
    serviceWorkers: "block",
    locale: "zh-CN",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4187 --strictPort",
    cwd: "../..",
    url: baseURL,
  },
})
