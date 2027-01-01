import { defineConfig } from "@playwright/test"

const port = process.env.PW_PORT || "4187"
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: ".",
  projects: [
    { name: "ui", testMatch: ["compact.spec.ts", "acceptance-v4.spec.ts", "acceptance-v3.spec.ts", "runner.spec.ts", "pages.spec.ts", "share.spec.ts", "schedule.spec.ts", "visual.spec.ts", "organize.spec.ts", "artifacts-v3.spec.ts", "composer.spec.ts", "attention.spec.ts", "side-panel.spec.ts", "unified.spec.ts", "release.spec.ts", "acceptance.spec.ts", "coding.spec.ts", "folder.spec.ts", "office.spec.ts", "work-example.spec.ts", "artifacts.spec.ts", "recovery.spec.ts", "interaction.spec.ts", "tasks.spec.ts", "language.spec.ts", "layout.spec.ts", "messages.spec.ts", "workspace.spec.ts", "settings.spec.ts", "tools.spec.ts", "files.spec.ts", "images.spec.ts", "image-agent.spec.ts", "backend.spec.ts", "entries.spec.ts", "documents.spec.ts", "terms.spec.ts", "sync.spec.ts"], outputDir: "../../test-results/ui" },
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
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: "../..",
    url: baseURL,
  },
})
