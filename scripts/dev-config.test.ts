import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { parseHash } from "../src/features/auth/parse-hash.ts"
import { loginPath, parseDevConfig } from "./dev-config.ts"
import { mergePublicConfig } from "./public-config.ts"

test("开发示例与公开配置的默认值一致，密钥默认为空", () => {
  const sample = parseDevConfig(readFileSync("config.example.yml", "utf8"))
  expect(sample).toEqual({ overrides: JSON.parse(readFileSync("public/config.json", "utf8")), apiKey: "" })
  expect(parseDevConfig("")).toEqual({ overrides: {}, apiKey: "" })
})

test("本机预设密钥与公开配置分开处理", () => {
  const { overrides, apiKey } = parseDevConfig(`apiBase: https://api.example.test
apiKey: " sk-a+b/c= "
oauthEnabled: true
oauthOnPreset: true
oauthClientId: web
loginLabel: 使用校园账号登录
features:
  readAloud: true`)
  expect(apiKey).toBe("sk-a+b/c=")
  expect(mergePublicConfig({ features: { dictation: true } }, overrides)).toEqual({
    apiBase: "https://api.example.test", loginUrl: "", oauthBase: "",
    oauthEnabled: true, oauthOnPreset: true, oauthClientId: "web",
    loginLabel: "使用校园账号登录",
    features: { dictation: true, readAloud: true },
  })
})

test.each(["apiKey: invalid-secret", "apiKey: [sk-secret", "apiKey: sk-secret\napiKey: sk-other",
  "value: &id sk-secret\napiKey: *id", "- sk-secret"])("开发配置错误不会带出原值 %#", source => {
  expect(() => parseDevConfig(source)).toThrow(/^config\.yml(?!.*secret)/)
})

test.each([{ apiKey: "sk-secret" }, { oauth: { client_secret: "secret" } }, { siteName: "sk-secret" }])(
  "公开配置和运行时覆盖均拒绝密钥 %#", value => {
    expect(() => mergePublicConfig(value, {})).toThrow("Public configuration must not contain credentials.")
    expect(() => mergePublicConfig({}, value)).toThrow("Public configuration must not contain credentials.")
  },
)

test("开发登录链接能被页面按配置的接口地址识别", () => {
  const apiBase = "https://api.example.test/gateway"
  const hash = new URL(loginPath("sk-a+b/c=", apiBase), "http://localhost:5173").hash
  expect(parseHash(hash, apiBase)).toEqual({ kind: "login", apiKey: "sk-a+b/c=" })
})
