// 开启图片中继时的容器入口。静态服务只监听容器内部，对外端口由中继占用。
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serveWithRelay } from "../scripts/image-relay.ts"

const { upstream } = JSON.parse(readFileSync(join(tmpdir(), "relay.json"), "utf8"))
const site = spawn("serve", ["web", "-l", "tcp://127.0.0.1:3001", "-c", join(tmpdir(), "serve.json"), "--no-port-switching", "--no-request-logging"], { stdio: "inherit" })
site.on("exit", code => process.exit(code ?? 1))
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => site.kill(signal))
serveWithRelay(upstream, "http://127.0.0.1:3001", 3000)
