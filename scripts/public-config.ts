import { readFileSync } from "node:fs"
import { isApiKey } from "../src/features/auth/parse-hash.ts"

const privateFields = new Set([
  "key", "apikey", "token", "accesstoken", "refreshtoken", "idtoken", "clientsecret", "password", "authorization",
])

// Check nested settings too. Never include the offending value in a build or server log.
function rejectCredentials(value: unknown) {
  const message = "Public configuration must not contain credentials."
  if (typeof value === "string" && isApiKey(value.trim())) throw new Error(message)
  if (!value || typeof value !== "object") return
  for (const [name, item] of Object.entries(value)) {
    const field = name.toLowerCase().replace(/[-_]/g, "").replace(/^chat/, "").replace(/^oauth/, "")
    if (privateFields.has(field)) throw new Error(message)
    rejectCredentials(item)
  }
}

export function mergePublicConfig(file: Record<string, unknown>, overrides: Record<string, unknown>) {
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("Invalid config.json format.")
  rejectCredentials(file)
  rejectCredentials(overrides)
  const config = { ...file, ...overrides }
  if (overrides.apiBase !== undefined) {
    config.loginUrl = overrides.loginUrl ?? ""
    config.oauthBase = overrides.oauthBase ?? ""
  }
  if (overrides.features && typeof overrides.features === "object" && !Array.isArray(overrides.features)
    && file.features !== undefined) {
    if (!file.features || typeof file.features !== "object" || Array.isArray(file.features)) {
      throw new Error("features 应为对象。")
    }
    config.features = { ...file.features, ...overrides.features }
  }
  return config
}

export function readPublicConfig(filename: string, overrides: Record<string, unknown> = {}) {
  let file
  try {
    file = JSON.parse(readFileSync(filename, "utf8"))
  } catch {
    throw new Error("Cannot read config.json. Check its location and JSON syntax.")
  }
  return mergePublicConfig(file, overrides)
}
