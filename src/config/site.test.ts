import { expect, test } from "vitest"
import cases from "../../server/tests/config-cases.json"
import { parseSite } from "./site"

const origin = "https://app.example.test"

// 后端启动时用同一份用例检查配置，两边的规则不会各走各的。
test.each(cases as { config: unknown; error?: string }[])("与后端的检查结果一致 $config", ({ config, error, ...expected }) => {
  const parse = () => parseSite(config, "https://chat.invalid")
  if (error !== undefined) return expect(parse).toThrow(error)
  const { apiBase, loginUrl, oauth } = parse()
  expect({ apiBase, loginUrl, ...oauth && { oauthBase: oauth.base } }).toEqual(expected)
})

test("默认使用本站根地址，普通登录不重复跳转到聊天首页", () => {
  expect(parseSite({}, origin)).toMatchObject({
    apiBase: origin, loginUrl: origin, hasLoginRedirect: false, consoleUrl: "", defaultModel: "",
  })
  expect(parseSite({ loginUrl: "/" }, origin).hasLoginRedirect).toBe(false)
  expect(parseSite({ apiBase: "/gateway/" }, origin)).toMatchObject({
    loginUrl: origin + "/gateway", hasLoginRedirect: true,
  })
})

test("站点名称默认为 NewChat-ui，可由配置修改", () => {
  expect(parseSite({}, origin).name).toBe("NewChat-ui")
  expect(parseSite({ siteName: "  " }, origin).name).toBe("NewChat-ui")
  expect(parseSite({ siteName: " 校园助手 " }, origin).name).toBe("校园助手")
  expect(() => parseSite({ siteName: 1 }, origin)).toThrow("siteName")
})

test("登录按钮名称默认为「使用 New API 登录」，可由配置修改", () => {
  expect(parseSite({}, origin).loginLabel).toBe("使用 New API 登录")
  expect(parseSite({ loginLabel: " " }, origin).loginLabel).toBe("使用 New API 登录")
  expect(parseSite({ loginLabel: " 使用校园账号登录 " }, origin).loginLabel).toBe("使用校园账号登录")
  expect(() => parseSite({ loginLabel: false }, origin)).toThrow("loginLabel")
})

const modes = { pages: true, schedule: true, runCode: true, widgets: true, imagePreview: true, autoOpen: true, summary: true, statusAsk: true, memory: true, suggestions: true, notify: true, unified: true, work: true, code: true, agents: true, office: true }

test("语音开关可以分别启用，旧配置和未指定的开关默认关闭", () => {
  expect(parseSite({}, origin).features).toEqual({ dictation: false, voiceMode: false, readAloud: false, ...modes })
  expect(parseSite({ features: { readAloud: true } }, origin).features)
    .toEqual({ dictation: false, voiceMode: false, readAloud: true, ...modes })
  expect(parseSite({ features: { dictation: true, voiceMode: true, readAloud: false } }, origin).features)
    .toEqual({ dictation: true, voiceMode: true, readAloud: false, ...modes })
})

test("通知、工作、编程、子智能体和办公导出默认开启，站点可逐项关闭", () => {
  expect(parseSite({ features: { pages: false, schedule: false, runCode: false, widgets: false, autoOpen: false, summary: false, statusAsk: false, memory: false, suggestions: false, notify: false, work: false, office: false } }, origin).features)
    .toMatchObject({ pages: false, schedule: false, runCode: false, widgets: false, autoOpen: false, summary: false, statusAsk: false, memory: false, suggestions: false, notify: false, work: false, code: true, agents: true, office: false })
})

test.each([null, [], "true", { dictation: "true" }, { readAloud: null }, { voiceMode: 1 }, { work: "false" }, { agents: 0 }, { pages: "true" }, { schedule: 1 }, { runCode: "false" }, { widgets: "true" }, { autoOpen: 1 }, { imagePreview: "true" }, { summary: "on" }, { statusAsk: "on" }, { memory: "on" }])(
  "拒绝格式错误的语音功能配置 %o", features => {
    expect(() => parseSite({ features }, origin)).toThrow("features")
  },
)

test("普通站点默认跳到 New API，设有独立主页时优先跳主页", () => {
  const apiBase = "https://api.example.test"
  expect(parseSite({ apiBase }, origin)).toMatchObject({ loginUrl: apiBase, oauth: null })
  expect(parseSite({ apiBase, loginUrl: "https://home.example.test", oauthClientId: "unused" }, origin))
    .toMatchObject({ loginUrl: "https://home.example.test/", oauth: null })
})

test("预设默认直接登录，只有 OAuth 和预设开关都开启才先尝试授权", () => {
  const oauth = { oauthEnabled: true, oauthClientId: "chat" }
  expect(parseSite({}, origin).oauthOnPreset).toBe(false)
  expect(parseSite(oauth, origin).oauthOnPreset).toBe(false)
  expect(parseSite({ oauthOnPreset: true }, origin).oauthOnPreset).toBe(false)
  expect(parseSite({ ...oauth, oauthOnPreset: true }, origin).oauthOnPreset).toBe(true)
  expect(() => parseSite({ oauthOnPreset: "true" }, origin)).toThrow("oauthOnPreset")
})

test("OAuth 地址独立于聊天接口和主页，保留路径前缀，回调指向聊天页", () => {
  const options = {
    apiBase: "/gateway", loginUrl: "https://home.example.test",
    oauthEnabled: true, oauthClientId: "chat", oauthBase: "https://auth.example.test/new/",
  }
  expect(parseSite(options, origin).oauth).toEqual({
    clientId: "chat", base: "https://auth.example.test/new", redirectUri: origin + "/oauth/callback",
  })
  expect(parseSite({ ...options, oauthEnabled: false, oauthBase: "" }, origin).oauth).toBeNull()
})

test.each([
  { apiBase: "", oauthBase: "", loginUrl: "", base: origin, login: origin },
  { apiBase: "/gateway/", oauthBase: " ", loginUrl: "/login", base: origin + "/gateway", login: origin + "/login" },
  { apiBase: "/gateway", oauthBase: "/", loginUrl: "", base: origin, login: origin + "/gateway" },
  { apiBase: "/gateway", oauthBase: "/gateway/", loginUrl: "/gateway", base: origin + "/gateway", login: origin + "/gateway" },
])("登录页和 OAuth 可独立指定，也可以和接口同址 %o", ({ apiBase, loginUrl, oauthBase, base, login }) => {
  const config = parseSite({ apiBase, loginUrl, oauthBase, oauthEnabled: true, oauthClientId: "chat" }, origin)
  expect(config).toMatchObject({
    loginUrl: login, hasLoginRedirect: true, oauth: { base, redirectUri: origin + "/oauth/callback" },
  })
})

test.each(["/bad?x=1", "http://auth.example.test", "//other.test", "https://user@auth.example.test"])(
  "拒绝无效的 OAuth 根地址 %s", (oauthBase) => {
    expect(() => parseSite({
      apiBase: "https://api.example.test/gateway", oauthEnabled: true, oauthClientId: "chat", oauthBase,
    }, origin)).toThrow()
  },
)

test("可为接口设置子路径，登录和充值支持单独配置", () => {
  const config = parseSite({
    apiBase: "/gateway/", loginUrl: "/auth/login", consoleUrl: "https://billing.example.test/",
    visionModels: ["custom-vision"], defaultModel: "custom-vision",
  }, origin)
  expect(config.apiBase).toBe(origin + "/gateway")
  expect(config.loginUrl).toBe(origin + "/auth/login")
  expect(config.consoleUrl).toBe("https://billing.example.test/")
  expect(config.visionModels.has("custom-vision")).toBe(true)
})

test.each([
  { apiBase: "http://api.example.test" }, { apiBase: "//other.test" },
  { apiBase: "https://user@other.test" }, { apiBase: "/api?test=1" },
  { apiBase: "/gateway/v1/" }, { loginUrl: "javascript:void(0)" },
  { oauthEnabled: true }, { oauthEnabled: "false" },
  { consoleUrl: "data:text/plain,anything" }, { consoleUrl: "/#fragment" },
  { quotaPerUnit: 0 }, { quotaDisplayType: "?" }, { visionModels: "text" },
])("拒绝错误配置 %o", (config) => {
  expect(() => parseSite(config, origin)).toThrow()
})
