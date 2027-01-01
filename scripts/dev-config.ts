import { readFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "vite"
import { parseDocument } from "yaml"
import { parseSite } from "../src/config/site.ts"
import { isApiKey } from "../src/features/auth/parse-hash.ts"
import { readPublicConfig } from "./public-config.ts"

export function parseDevConfig(source: string) {
  let data: unknown
  try {
    // Parser diagnostics can contain the source line, including the local key.
    const doc = parseDocument(source, { prettyErrors: false, logLevel: "silent" })
    if (doc.errors.length || doc.warnings.length) throw new Error()
    data = doc.contents === null ? {} : doc.toJS({ maxAliasCount: 0 })
  } catch {
    throw new Error("config.yml 格式错误，请检查缩进、重复字段和 YAML 语法。")
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("config.yml 需要使用键值对。")
  const { apiKey: raw, ...overrides } = data as Record<string, unknown>
  const apiKey = typeof raw === "string" ? raw.trim() : raw
  if (apiKey != null && apiKey !== "" && !isApiKey(apiKey)) throw new Error("config.yml 的 apiKey 格式错误。")
  return { overrides, apiKey: typeof apiKey === "string" ? apiKey : "" }
}

export function readDevConfig(root: string) {
  let source = ""
  try {
    source = readFileSync(path.join(root, "config.yml"), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("无法读取 config.yml。")
  }
  return parseDevConfig(source)
}

export function loginPath(apiKey: string, apiBase: string) {
  return `/#key=${encodeURIComponent(apiKey)}&url=${encodeURIComponent(apiBase)}`
}

const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"]

export const devConfig: Plugin = {
  name: "dev-config",
  apply: (_, { command, mode, isPreview }) => command === "serve" && mode === "development" && !isPreview,
  // npm run dev:full 启动后端时填写这个地址。单独运行 npm run dev 时浏览器直连。
  config: () => process.env.DEV_BACKEND ? { server: { proxy: { "/backend": process.env.DEV_BACKEND } } } : undefined,
  configureServer(server) {
    const { root, publicDir, logger } = server.config
    const { overrides, apiKey } = readDevConfig(root)
    const config = readPublicConfig(path.join(publicDir, "config.json"), overrides)
    parseSite(config, "http://localhost")
    const backend = process.env.DEV_BACKEND
    // 可以转发的网盘由后端决定。后端还在编译时先不显示，刷新页面即可。
    const servers = async () => {
      if (!backend) return
      const config = await fetch(backend + "/config.json").then(r => r.json(), () => undefined) as { syncServers?: unknown } | undefined
      return config?.syncServers
    }

    server.middlewares.use((req, res, next) => {
      const pathname = req.url?.split("?")[0]
      if (pathname === "/config.json") {
        void servers().then(syncServers => res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify({ ...config, backend: !!backend, syncServers })))
      } else if (apiKey && pathname === "/dev-login") {
        const protocol = server.config.server.https ? "https" : "http"
        const local = URL.parse(`${protocol}://${req.headers.host}`)
        if (!loopback.includes(req.socket.remoteAddress ?? "") ||
            !local || !["localhost", "127.0.0.1", "[::1]"].includes(local.hostname)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("开发登录只能从本机访问。")
          return
        }
        const { apiBase } = parseSite(config, local.origin)
        res.writeHead(302, {
          Location: loginPath(apiKey, apiBase), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        }).end()
      } else next()
    })

    if (!apiKey) return
    const printUrls = server.printUrls.bind(server)
    server.printUrls = () => {
      printUrls()
      const local = server.resolvedUrls?.local[0]
      if (local) logger.info(`  ➜  开发登录: ${local}dev-login`)
    }
  },
}
