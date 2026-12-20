import { readFile } from "node:fs/promises"
import path from "node:path"
import { loadEnv, type Plugin } from "vite"
import { parseSite } from "../src/config/site.ts"
import { isApiKey } from "../src/features/auth/parse-hash.ts"

// 只按下面列出的变量名取值，不解析 .env 文件，也不输出任何变量的值。
// 变量不用 VITE_ 前缀，Vite 不会把它们注入页面代码，构建产物里也就不会出现。
const texts = {
  CHAT_SITE_NAME: "siteName",
  CHAT_LOGIN_LABEL: "loginLabel",
  CHAT_API_BASE: "apiBase",
  CHAT_LOGIN_URL: "loginUrl",
  CHAT_OAUTH_BASE: "oauthBase",
  CHAT_OAUTH_CLIENT_ID: "oauthClientId",
  CHAT_CONSOLE_URL: "consoleUrl",
  CHAT_APP_URL: "appUrl",
  CHAT_DEFAULT_MODEL: "defaultModel",
  CHAT_QUOTA_DISPLAY_TYPE: "quotaDisplayType",
  CHAT_IMAGE_MODEL: "imageModel",
}
const numbers = {
  CHAT_MAX_FILE_MB: "maxFileMB",
  CHAT_MAX_QUESTION_MB: "maxQuestionMB",
  CHAT_MAX_STORAGE_MB: "maxStorageMB",
  CHAT_QUOTA_PER_UNIT: "quotaPerUnit",
  CHAT_USD_EXCHANGE_RATE: "usdExchangeRate",
  CHAT_MAX_PDF_MB: "maxPdfMB",
  CHAT_MAX_PDF_PAGES: "maxPdfPages",
  CHAT_MAX_SCAN_PAGES: "maxScanPages",
  CHAT_MAX_DOCUMENT_CHARS: "maxDocumentChars",
}
const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"]

export function readDevEnv(env: Record<string, string | undefined>) {
  const overrides: Record<string, unknown> = {}
  const names: string[] = []
  function value(name: string) {
    const text = env[name]?.trim()
    if (text) names.push(name)
    return text
  }
  function readFlags(fields: Record<string, string>, target: Record<string, unknown>) {
    for (const [name, field] of Object.entries(fields)) {
      const flag = value(name)?.toLowerCase()
      if (!flag) continue
      if (flag !== "true" && flag !== "false") throw new Error(`${name} 应为 true 或 false。`)
      target[field] = flag === "true"
    }
  }
  for (const [name, field] of Object.entries(texts)) {
    const text = value(name)
    if (text) overrides[field] = text
  }
  // 切换开发接口或显式留空时，让站点解析器回退到当前接口，避免沿用文件里的旧地址。
  if (overrides.apiBase || env.CHAT_LOGIN_URL !== undefined) overrides.loginUrl ??= ""
  if (overrides.apiBase || env.CHAT_OAUTH_BASE !== undefined) overrides.oauthBase ??= ""
  readFlags({
    CHAT_OAUTH_ENABLED: "oauthEnabled", CHAT_ALLOW_API_BASE_EDIT: "allowApiBaseEdit",
  }, overrides)
  const features = {}
  readFlags({
    CHAT_DICTATION: "dictation", CHAT_VOICE_MODE: "voiceMode", CHAT_READ_ALOUD: "readAloud",
  }, features)
  if (Object.keys(features).length) overrides.features = features
  for (const [name, field] of Object.entries(numbers)) {
    const text = value(name)
    if (!text) continue
    const number = Number(text)
    if (!Number.isFinite(number)) throw new Error(`${name} 应为数字。`)
    overrides[field] = number
  }
  const models = value("CHAT_VISION_MODELS")
  if (models) overrides.visionModels = models.split(",").map((id) => id.trim()).filter(Boolean)
  const pdfModels = value("CHAT_PDF_MODELS")
  if (pdfModels) overrides.pdfModels = pdfModels.split(",").map(id => id.trim()).filter(Boolean)
  const apiKey = value("CHAT_API_KEY")
  if (apiKey && !isApiKey(apiKey)) throw new Error("CHAT_API_KEY 应为以 sk- 开头的令牌。")
  return { overrides, apiKey, names }
}

export function mergeDevConfig(file: Record<string, unknown>, overrides: Record<string, unknown>) {
  const config = { ...file, ...overrides }
  if (overrides.features && typeof overrides.features === "object" && file.features !== undefined) {
    if (!file.features || typeof file.features !== "object" || Array.isArray(file.features)) {
      throw new Error("features 应为对象。")
    }
    config.features = { ...file.features, ...overrides.features }
  }
  return config
}

// 与 New API 聊天预设打开页面时的链接格式相同，页面按原有流程登录。
export function loginPath(apiKey: string, apiBase: string) {
  return `/#key=${encodeURIComponent(apiKey)}&url=${encodeURIComponent(apiBase)}`
}

export const devEnv: Plugin = {
  name: "dev-env",
  apply: (_, { command, mode }) => command === "serve" && mode === "development",
  async configureServer(server) {
    const { envDir, mode, publicDir, logger } = server.config
    const { overrides, apiKey, names } = readDevEnv(loadEnv(mode, envDir, "CHAT_"))
    if (!apiKey && !Object.keys(overrides).length) return

    async function config() {
      const file = JSON.parse(await readFile(path.join(publicDir, "config.json"), "utf8"))
      return mergeDevConfig(file, overrides)
    }
    try {
      parseSite(await config(), "http://localhost")
    } catch (error) {
      throw new Error(`开发配置有误，请检查 .env 和 public/config.json。${(error as Error).message}`)
    }

    server.middlewares.use(async (req, res, next) => {
      const pathname = req.url?.split("?")[0]
      try {
        if (pathname === "/config.json") {
          const body = JSON.stringify(await config())
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(body)
        } else if (apiKey && pathname === "/dev-login") {
          // 用 --host 对局域网开放开发服务器时，令牌仍只交给本机浏览器。
          if (!loopback.includes(req.socket.remoteAddress ?? "")) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("开发登录只能从本机访问。")
            return
          }
          const protocol = server.config.server.https ? "https" : "http"
          const { apiBase } = parseSite(await config(), `${protocol}://${req.headers.host}`)
          res.writeHead(302, { Location: loginPath(apiKey, apiBase), "Cache-Control": "no-store" }).end()
        } else {
          next()
        }
      } catch (error) {
        next(error)
      }
    })

    const printUrls = server.printUrls.bind(server)
    server.printUrls = () => {
      printUrls()
      logger.info(`  ➜  .env 生效: ${names.join("、")}`)
      const local = server.resolvedUrls?.local[0]
      if (apiKey && local) logger.info(`  ➜  开发登录: ${local}dev-login`)
    }
  },
}
