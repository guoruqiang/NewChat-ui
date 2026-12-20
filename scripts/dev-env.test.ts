import { expect, test } from "vitest"
import { parseSite } from "../src/config/site.ts"
import { parseHash } from "../src/features/auth/parse-hash.ts"
import { loginPath, mergeDevConfig, readDevEnv } from "./dev-env.ts"

test("按变量名读入配置，切换开发接口时重置未指定的登录页和授权地址", () => {
  expect(readDevEnv({
    CHAT_API_BASE: " https://api.example.test ",
    CHAT_LOGIN_URL: "",
    CHAT_VISION_MODELS: "a, b,",
    CHAT_QUOTA_PER_UNIT: "1000",
    CHAT_API_KEY: "sk-demo",
    OTHER: "x",
  })).toEqual({
    overrides: {
      apiBase: "https://api.example.test", loginUrl: "", oauthBase: "",
      visionModels: ["a", "b"], quotaPerUnit: 1000,
    },
    apiKey: "sk-demo",
    names: ["CHAT_API_BASE", "CHAT_QUOTA_PER_UNIT", "CHAT_VISION_MODELS", "CHAT_API_KEY"],
  })
})

test("开发服务器合并配置时，登录页和授权地址分别沿用接口地址或使用填写值", () => {
  const file = {
    apiBase: "/file", loginUrl: "/old-login", oauthBase: "/old-auth",
    oauthEnabled: true, oauthClientId: "chat",
  }
  const origin = "http://localhost"
  const apiBase = "https://api.example.test/new"
  function resolve(env: Record<string, string>) {
    const { overrides } = readDevEnv(env)
    const { loginUrl, oauth } = parseSite(mergeDevConfig(file, overrides), origin)
    return [loginUrl, oauth?.base]
  }
  expect(resolve({})).toEqual([origin + "/old-login", origin + "/old-auth"])
  expect(resolve({ CHAT_LOGIN_URL: " ", CHAT_OAUTH_BASE: "" })).toEqual([origin + "/file", origin + "/file"])
  expect(resolve({ CHAT_API_BASE: apiBase + "/" })).toEqual([apiBase, apiBase])
  expect(resolve({ CHAT_API_BASE: apiBase, CHAT_LOGIN_URL: "/home" })).toEqual([origin + "/home", apiBase])
  expect(resolve({ CHAT_API_BASE: apiBase, CHAT_OAUTH_BASE: "/oauth/" })).toEqual([apiBase, origin + "/oauth"])
  expect(resolve({ CHAT_API_BASE: apiBase, CHAT_LOGIN_URL: apiBase, CHAT_OAUTH_BASE: apiBase }))
    .toEqual([apiBase, apiBase])
})

test("填错时只报变量名，不带出填写的值", () => {
  expect(() => readDevEnv({ CHAT_USD_EXCHANGE_RATE: "seven" })).toThrow(/^CHAT_USD_EXCHANGE_RATE 应为数字。$/)
  expect(() => readDevEnv({ CHAT_API_KEY: "secret-value" })).toThrow(/^CHAT_API_KEY 应为以 sk- 开头的令牌。$/)
})

test("语音开发变量逐项覆盖，留空时保留站点配置", () => {
  const file = { features: { dictation: false, readAloud: true, voiceMode: true } }
  const { overrides, names } = readDevEnv({
    CHAT_DICTATION: "True", CHAT_VOICE_MODE: "false", CHAT_READ_ALOUD: " ",
  })
  expect(names).toEqual(["CHAT_DICTATION", "CHAT_VOICE_MODE"])
  expect(overrides).toEqual({ features: { dictation: true, voiceMode: false } })
  expect(mergeDevConfig(file, overrides).features).toEqual({ dictation: true, readAloud: true, voiceMode: false })
  expect(mergeDevConfig({}, readDevEnv({ CHAT_READ_ALOUD: "true" }).overrides))
    .toEqual({ features: { readAloud: true } })
  expect(() => mergeDevConfig({ features: [] }, overrides)).toThrow("features 应为对象。")
  expect(() => readDevEnv({ CHAT_READ_ALOUD: "secret-value" })).toThrow(/^CHAT_READ_ALOUD 应为 true 或 false。$/)
})

test("登录按钮名称可由 CHAT_LOGIN_LABEL 设置", () => {
  const { overrides, names } = readDevEnv({ CHAT_LOGIN_LABEL: " 使用校园账号登录 " })
  expect(overrides).toEqual({ loginLabel: "使用校园账号登录" })
  expect(names).toEqual(["CHAT_LOGIN_LABEL"])
})

test("OAuth 开关允许显式关闭，不读取客户端密钥", () => {
  const { overrides } = readDevEnv({
    CHAT_OAUTH_ENABLED: "TRUE", CHAT_OAUTH_CLIENT_ID: " public-app ", CHAT_OAUTH_CLIENT_SECRET: "ignored",
    CHAT_OAUTH_BASE: " https://auth.example.test ",
  })
  expect(overrides).toEqual({ oauthEnabled: true, oauthBase: "https://auth.example.test", oauthClientId: "public-app" })
  expect(readDevEnv({ CHAT_OAUTH_ENABLED: "false" }).overrides).toEqual({ oauthEnabled: false })
  expect(() => readDevEnv({ CHAT_OAUTH_ENABLED: "maybe" })).toThrow("CHAT_OAUTH_ENABLED")
})

test("开发登录链接能被页面按配置的接口地址识别", () => {
  const apiBase = "https://api.example.test/gateway"
  const hash = new URL(loginPath("sk-a+b/c=", apiBase), "http://localhost:5173").hash
  expect(parseHash(hash, apiBase)).toEqual({ kind: "login", apiKey: "sk-a+b/c=" })
})

test("允许手动修改接口地址需要显式开启，错误只提示变量名", () => {
  expect(readDevEnv({ CHAT_ALLOW_API_BASE_EDIT: "TRUE" }).overrides).toEqual({ allowApiBaseEdit: true })
  expect(readDevEnv({ CHAT_ALLOW_API_BASE_EDIT: "false" }).overrides).toEqual({ allowApiBaseEdit: false })
  expect(() => readDevEnv({ CHAT_ALLOW_API_BASE_EDIT: "other" })).toThrow("CHAT_ALLOW_API_BASE_EDIT 应为 true 或 false。")
})
