// Only these public Docker Compose settings may reach config.json.
const texts = {
  CHAT_SITE_NAME: "siteName",
  CHAT_API_BASE: "apiBase",
  CHAT_LOGIN_URL: "loginUrl",
  CHAT_LOGIN_LABEL: "loginLabel",
  CHAT_OAUTH_BASE: "oauthBase",
  CHAT_OAUTH_CLIENT_ID: "oauthClientId",
  CHAT_CONSOLE_URL: "consoleUrl",
  CHAT_APP_URL: "appUrl",
  CHAT_DEFAULT_MODEL: "defaultModel",
  CHAT_QUOTA_DISPLAY_TYPE: "quotaDisplayType",
  CHAT_SVG_MODEL: "svgModel",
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

export function readFlag(name: string, env: Record<string, string | undefined> = process.env) {
  const flag = env[name]?.trim().toLowerCase()
  if (!flag) return
  if (flag !== "true" && flag !== "false") throw new Error(`${name} 应为 true 或 false。`)
  return flag === "true"
}

export function readPublicEnv(env: Record<string, string | undefined>) {
  const overrides: Record<string, unknown> = {}
  function value(name: string) {
    return env[name]?.trim()
  }
  function readFlags(fields: Record<string, string>, target: Record<string, unknown>) {
    for (const [name, field] of Object.entries(fields)) {
      const flag = readFlag(name, env)
      if (flag !== undefined) target[field] = flag
    }
  }
  for (const [name, field] of Object.entries(texts)) {
    const text = value(name)
    if (text) overrides[field] = text
  }
  if (env.CHAT_LOGIN_URL !== undefined) overrides.loginUrl ??= ""
  if (env.CHAT_OAUTH_BASE !== undefined) overrides.oauthBase ??= ""
  readFlags({
    CHAT_OAUTH_ENABLED: "oauthEnabled", CHAT_OAUTH_ON_PRESET: "oauthOnPreset",
    CHAT_ALLOW_API_BASE_EDIT: "allowApiBaseEdit",
  }, overrides)
  const features = {}
  readFlags({
    CHAT_DICTATION: "dictation", CHAT_VOICE_MODE: "voiceMode", CHAT_READ_ALOUD: "readAloud",
    CHAT_PAGES: "pages",
    CHAT_SCHEDULE: "schedule",
    CHAT_RUN_CODE: "runCode",
    CHAT_WIDGETS: "widgets",
    CHAT_IMAGE_PREVIEW: "imagePreview",
    CHAT_AUTO_OPEN: "autoOpen",
    CHAT_SUMMARY: "summary",
    CHAT_STATUS_ASK: "statusAsk",
    CHAT_MEMORY: "memory",
    CHAT_SUGGESTIONS: "suggestions",
    CHAT_NOTIFY: "notify",
    CHAT_UNIFIED: "unified",
    CHAT_WORK_MODE: "work", CHAT_CODE_MODE: "code", CHAT_AGENTS: "agents", CHAT_OFFICE_EXPORT: "office",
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
  return overrides
}
