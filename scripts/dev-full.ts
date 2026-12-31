// 同时启动后端和 Vite。上游地址取自 config.yml 的 apiBase，密钥不会传给后端。
import { spawn, type ChildProcess } from "node:child_process"
import path from "node:path"
import { parseSite } from "../src/config/site.ts"
import { readDevConfig } from "./dev-config.ts"
import { readPublicConfig } from "./public-config.ts"

const root = path.resolve(import.meta.dirname, "..")
const local = "http://localhost"
const port = process.env.DEV_BACKEND_PORT || "3100"
const { overrides } = readDevConfig(root)
const { apiBase } = parseSite(readPublicConfig(path.join(root, "public/config.json"), overrides), local)
const upstream = process.env.API_UPSTREAM || (apiBase.startsWith(local + "/") || apiBase === local ? "" : apiBase)
if (!upstream) throw new Error("请在 config.yml 填写 apiBase，或用环境变量 API_UPSTREAM 指定 New API 的地址。")

const children: ChildProcess[] = []
function start(command: string, args: string[], env: Record<string, string>) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env }, shell: process.platform === "win32" })
  child.on("error", () => stop("无法启动 " + command + "。"))
  child.on("exit", code => stop(command + " 已退出，代码 " + code + "。"))
  children.push(child)
}
let stopping = false
function stop(reason?: string) {
  if (stopping) return
  stopping = true
  if (reason) console.error(reason)
  for (const child of children) child.kill("SIGTERM")
  process.exitCode = reason ? 1 : 0
}
process.on("SIGINT", () => stop())
process.on("SIGTERM", () => stop())

start("cargo", ["run", "--locked", "--manifest-path", "server/Cargo.toml"], {
  API_UPSTREAM: upstream, PORT: port, CONFIG_FILE: "public/config.json", DATA_DIR: "test-results/dev-data",
})
start("npx", ["vite", ...process.argv.slice(2)], { DEV_BACKEND: "http://127.0.0.1:" + port })
