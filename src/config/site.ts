// 登录片段中的地址仅用于核对，不能指定请求目标。
function endpoint(value: string, origin: string) {
  if (!/^(https?:\/\/|\/(?!\/))/i.test(value) || /[\\?#\s]/.test(value)) {
    throw new Error("地址应为完整网址或以单个斜杠开头的路径。")
  }
  let url: URL
  try {
    url = new URL(value, origin)
  } catch {
    // Avoid echoing the original URL in container logs.
    throw new Error("服务地址格式错误。")
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.username || url.password || (url.protocol !== "https:" && !local)) {
    throw new Error("请使用安全的服务地址。")
  }
  return url.href
}

function apiRoot(value: string, origin: string) {
  const base = endpoint(value, origin).replace(/\/+$/, "")
  if (/\/v1$/i.test(base)) throw new Error("接口根地址请去掉末尾的 /v1。")
  return base
}

// 用户改地址只作用于手动登录，登录链接和 OAuth 始终绑定部署配置。
export function manualApiBase(value: string) {
  if (!/^https?:\/\//i.test(value.trim())) throw new Error("请填写完整的接口根地址。")
  const base = apiRoot(value.trim(), site.apiBase)
  if (!site.allowApiBaseEdit && base !== site.apiBase) throw new Error("本站未开放修改接口地址。")
  return base
}

function parseFeatures(value: unknown = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("features 应为对象。")
  }
  function flag(key: string, fallback = false) {
    const enabled = (value as Record<string, unknown>)[key]
    if (enabled === undefined) return fallback
    if (typeof enabled !== "boolean") throw new Error(`features.${key} 应为布尔值。`)
    return enabled
  }
  return {
    dictation: flag("dictation"),
    voiceMode: flag("voiceMode"),
    readAloud: flag("readAloud"),
    // 以下能力由站点统一控制，默认开启。关闭后用户设置中不再出现对应开关，已保存的成果仍可阅读。
    pages: flag("pages", true),
    schedule: flag("schedule", true),
    runCode: flag("runCode", true),
    widgets: flag("widgets", true),
    imagePreview: flag("imagePreview", true),
    autoOpen: flag("autoOpen", true),
    summary: flag("summary", true),
    statusAsk: flag("statusAsk", true),
    memory: flag("memory", true),
    suggestions: flag("suggestions", true),
    notify: flag("notify", true),
    unified: flag("unified", true),
    work: flag("work", true),
    code: flag("code", true),
    agents: flag("agents", true),
    office: flag("office", true),
  }
}

export function parseSite(data: unknown, origin: string) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("配置格式错误。")
  const config = data as Record<string, unknown>
  function text(key: string, fallback = "") {
    const value = config[key] ?? fallback
    if (typeof value !== "string") throw new Error(`${key} 应为文字。`)
    return value.trim()
  }
  function positive(key: string, fallback: number) {
    const value = config[key] ?? fallback
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new Error(`${key} 应为正数。`)
    }
    return value
  }
  const apiBase = apiRoot(text("apiBase") || "/", origin)
  function flag(key: string, fallback = false) {
    const value = config[key]
    if (value !== undefined && typeof value !== "boolean") throw new Error(`${key} 应为布尔值。`)
    return value ?? fallback
  }
  const allowApiBaseEdit = flag("allowApiBaseEdit")
  const keyLogin = flag("keyLogin")
  const login = text("loginUrl")
  const loginUrl = login ? endpoint(login, origin) : apiBase
  const oauthEnabled = flag("oauthEnabled")
  const clientId = text("oauthClientId")
  if (oauthEnabled && !clientId) throw new Error("开启 OAuth 登录需要填写 oauthClientId。")
  const oauthRoot = text("oauthBase")
  const oauth = oauthEnabled ? {
    clientId,
    base: oauthRoot ? endpoint(oauthRoot, origin).replace(/\/+$/, "") : apiBase,
    redirectUri: origin + "/oauth/callback",
  } : null
  const consolePage = text("consoleUrl")
  const appPage = text("appUrl")
  const termsPage = text("termsUrl")
  const visionModels = config.visionModels ?? []
  if (!Array.isArray(visionModels) || !visionModels.every((id) => typeof id === "string" && id.trim())) {
    throw new Error("支持图片的模型应为模型 ID 数组。")
  }
  const currency = text("quotaDisplayType", "USD")
  const pdfModels = config.pdfModels ?? []
  if (!Array.isArray(pdfModels) || !pdfModels.every(id => typeof id === "string" && id.trim())) {
    throw new Error("pdfModels 应为模型 ID 数组。")
  }
  function pages(key: string, fallback: number) {
    const count = positive(key, fallback)
    if (!Number.isSafeInteger(count)) throw new Error(`${key} 应为正整数。`)
    return count
  }
  if (currency !== "USD" && currency !== "CNY") throw new Error("余额币种应为 USD 或 CNY。")
  return {
    name: text("siteName") || "NewChat-ui",
    // 登录弹窗第一个按钮的文字。开启 OAuth 时走授权，否则打开 loginUrl。
    loginLabel: text("loginLabel") || "使用 New API 登录",
    customLoginLabel: !!text("loginLabel"),
    apiBase,
    allowApiBaseEdit,
    keyLogin,
    cleanupLegacyWorker: config.cleanupLegacyWorker === true,
    loginUrl,
    oauth,
    oauthOnPreset: flag("oauthOnPreset") && !!oauth,
    // 普通登录指回聊天首页时打开密钥弹窗，避免刷新后仍停在原页。
    hasLoginRedirect: !!oauth || new URL(loginUrl).href !== new URL("/", origin).href,
    consoleUrl: consolePage && endpoint(consolePage, origin),
    appUrl: appPage && endpoint(appPage, origin),
    // 部署方自己的用户协议。不填就显示自带的通用模板。
    termsUrl: termsPage && endpoint(termsPage, origin),
    sync: flag("sync", true),
    // 允许浏览器直连用户填写的网盘地址，与模型接口地址无关。
    syncCustom: flag("syncCustom", true),
    // 由本站后端写入：它能转发哪些网盘。静态站点没有这一项。
    syncServers: (config.syncServers ?? []) as { id: string; name: string }[],
    maxFileMB: positive("maxFileMB", 20),
    maxQuestionMB: positive("maxQuestionMB", 50),
    maxStorageMB: positive("maxStorageMB", 500),
    defaultModel: text("defaultModel"),
    visionModels: new Set<string>(visionModels),
    features: parseFeatures(config.features),
    quotaPerUnit: positive("quotaPerUnit", 500_000),
    quotaDisplayType: currency,
    usdExchangeRate: positive("usdExchangeRate", 1),
    // 由本站后端在运行时写入，静态站点没有这一项。
    backend: flag("backend"),
    svgModel: text("svgModel"),
    imageModel: text("imageModel") || "gpt-image-2.6-flare",
    pdfModels: new Set<string>(pdfModels.map(id => id.trim())),
    maxPdfMB: positive("maxPdfMB", 10),
    maxPdfPages: pages("maxPdfPages", 50),
    maxScanPages: pages("maxScanPages", 10),
    maxDocumentChars: pages("maxDocumentChars", 400_000),
  }
}

export let site: ReturnType<typeof parseSite>

export function configureSite(data: unknown, origin: string) {
  site = parseSite(data, origin)
}
