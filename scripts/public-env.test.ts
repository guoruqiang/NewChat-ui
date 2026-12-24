import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseEnv } from "node:util"
import { expect, test } from "vitest"
import { parse } from "yaml"
import { parseSite } from "../src/config/site.ts"
import { mergePublicConfig } from "./public-config.ts"
import { readPublicEnv } from "./public-env.ts"

test("Compose 默认拉取发布镜像，启动不需要宿主机源码或配置挂载", () => {
  const { services } = parse(readFileSync("docker-compose.yml", "utf8"))
  const service = services["new-chat"]
  const example = parseEnv(readFileSync(".env.example", "utf8"))
  expect(example.NEW_CHAT_IMAGE).toBe("ag471782517/new-chat:latest")
  expect(service.image).toBe("${NEW_CHAT_IMAGE:-" + example.NEW_CHAT_IMAGE + "}")
  expect(service).not.toHaveProperty("build")
  expect(service.pull_policy).not.toBe("build")
  expect(service).not.toHaveProperty("volumes")
  expect(service.ports).toEqual(["${NEW_CHAT_PORT:-3000}:3000"])
})

test("同一份 Compose 配置默认引用 .env，也可切换为四项公开设置", () => {
  const compose = readFileSync("docker-compose.yml", "utf8")
  const { env_file, environment, ...service } = parse(compose).services["new-chat"]
  expect(env_file).toBe(".env")
  expect(environment).toBeUndefined()

  const inline = compose.replace("env_file: .env", "# env_file: .env")
    .replace(/^    # (environment:|  CHAT_)/gm, "    $1")
  expect(parse(inline).services["new-chat"]).toEqual({
    ...service,
    environment: {
      CHAT_API_BASE: "https://api.example.com",
      CHAT_OAUTH_ENABLED: "false",
      CHAT_OAUTH_CLIENT_ID: "",
      CHAT_OAUTH_ON_PRESET: "false",
    },
  })
  expect(compose).not.toMatch(/CHAT_API_KEY|CLIENT_SECRET/)
})

test("部署示例只配置公开设置，运行时忽略密钥变量", () => {
  const example = readFileSync(".env.example", "utf8")
  const template = parseEnv(example)
  expect(example).not.toMatch(/CHAT_API_KEY|CLIENT_SECRET/)
  expect(template.CHAT_OAUTH_ON_PRESET).toBe("false")
  expect(readPublicEnv({ CHAT_API_KEY: "sk-local", CHAT_OAUTH_CLIENT_SECRET: "private" })).toEqual({})
})

function generatedConfig(env: Record<string, string>) {
  const dir = resolve("test-results")
  mkdirSync(dir, { recursive: true })
  const cwd = mkdtempSync(join(dir, "container-config-"))
  try {
    const source = join(cwd, "dist/config.json")
    mkdirSync(join(cwd, "dist"))
    mkdirSync(join(cwd, "web"))
    const original = JSON.stringify({ siteName: "原站", imageRelay: true, features: { readAloud: true }, apiBase: "/api" })
    writeFileSync(source, original)
    execFileSync(process.execPath, ["--experimental-strip-types", resolve("deploy/serve-config.mjs")], {
      cwd, stdio: "pipe", env: { SystemRoot: process.env.SystemRoot, TMP: cwd, TEMP: cwd, TMPDIR: cwd, ...env },
    })
    expect(readFileSync(source, "utf8")).toBe(original)
    const web = readFileSync(join(cwd, "web/config.json"), "utf8")
    const serve = JSON.parse(readFileSync(join(cwd, "serve.json"), "utf8"))
    const headers = serve.headers[0].headers as { key: string; value: string }[]
    const csp = headers.find(h => h.key === "Content-Security-Policy")!.value
    const widget = serve.headers.find((rule: { source: string }) => rule.source === "widget.html").headers as typeof headers
    expect(widget).toContainEqual({ key: "X-DNS-Prefetch-Control", value: "off" })
    const runner = serve.headers.find((rule: { source: string }) => rule.source === "runner.html").headers as typeof headers
    expect(runner).toContainEqual({ key: "X-DNS-Prefetch-Control", value: "off" })
    const policy = runner.find(h => h.key === "Content-Security-Policy")!.value
    expect(policy).toContain("worker-src data:; connect-src 'none'; frame-src 'none';")
    expect(policy).toContain("sandbox allow-scripts;")
    expect(policy).not.toMatch(/allow-same-origin|'unsafe-eval'/)
    expect(csp).toContain("worker-src 'self';")
    const relay = join(cwd, "relay.json")
    return { relay: existsSync(relay) ? JSON.parse(readFileSync(relay, "utf8")) : undefined, web: JSON.parse(web), csp, widget: widget.find(h => h.key === "Content-Security-Policy")!.value }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test("镜像默认沿用只读配置和同源策略，不打开授权框架", () => {
  const { web, csp } = generatedConfig({})
  expect(web).toMatchObject({ siteName: "原站", apiBase: "/api", features: { readAloud: true } })
  expect(csp).toContain("connect-src 'self';")
  expect(csp).toContain("frame-src 'self';")
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(csp).toContain("frame-ancestors 'self';")
})

test.each([
  ["CHAT_API_BASE", "https://invalid:private-value"],
  ["CHAT_OAUTH_ON_PRESET", "private-value"],
  ["RELAY_UPSTREAM", "https://private-value@api.example.test"],
  ["CHAT_IMAGE_RELAY", "private-value"],
  ["API_ORIGIN", "private-value"],
  ["CONSOLE_ORIGIN", "https://private-value@console.example.test"],
])("容器拒绝无效的 %s，启动错误不包含配置值", (name, value) => {
  const start = () => generatedConfig({ [name]: value })
  expect(start).toThrow(/^(?![\s\S]*private-value)[\s\S]*Error:/)
})

test("容器启动时只导出公开设置，授权、接口和嵌入源分别生效", () => {
  const config = generatedConfig({
    CHAT_SITE_NAME: "站点 A", CHAT_API_BASE: "https://api.example.test/gateway",
    CHAT_LOGIN_LABEL: " 使用校园账号登录 ",
    CHAT_OAUTH_ENABLED: "true", CHAT_OAUTH_ON_PRESET: "true", CHAT_OAUTH_CLIENT_ID: "web",
    CHAT_OAUTH_BASE: "https://auth.example.test/account", CHAT_API_KEY: "sk-local",
    CHAT_OAUTH_CLIENT_SECRET: "never-publish", CHAT_DICTATION: "true", CHAT_RUN_CODE: "false", CHAT_WIDGETS: "false", CHAT_STATUS_ASK: "false", CHAT_MAX_FILE_MB: "32",
    CHAT_PDF_MODELS: "a, b", CONSOLE_ORIGIN: "https://console.example.test",
    API_ORIGIN: "https://extra.example.test",
  })
  expect(config.web).toMatchObject({
    siteName: "站点 A", oauthEnabled: true, oauthOnPreset: true, oauthClientId: "web",
    loginLabel: "使用校园账号登录",
    oauthBase: "https://auth.example.test/account", apiBase: "https://api.example.test/gateway",
    features: { dictation: true, readAloud: true, runCode: false, widgets: false, statusAsk: false }, maxFileMB: 32, pdfModels: ["a", "b"],
  })
  expect(JSON.stringify(config)).not.toMatch(/sk-local|never-publish/)
  expect(config.csp).toContain("connect-src 'self' https://api.example.test https://auth.example.test https://extra.example.test;")
  expect(config.csp).toContain("frame-src 'self' https://auth.example.test;")
  expect(config.csp).toContain("frame-ancestors 'self' https://console.example.test;")
  expect(config.widget).toContain("frame-ancestors 'self' https://console.example.test")
  expect(config.widget).toContain("sandbox allow-scripts;")
  expect(config.widget).toContain("frame-src 'none';")
})

test("授权服务跟随 API 时去掉路径并去重，关闭预设尝试保留普通授权", () => {
  const env = {
    CHAT_API_BASE: "https://api.example.test/v2", CHAT_OAUTH_ENABLED: "true",
    CHAT_OAUTH_CLIENT_ID: "chat", CHAT_OAUTH_ON_PRESET: "true",
  }
  expect(generatedConfig(env).csp).toContain("frame-src 'self' https://api.example.test;")
  const { csp } = generatedConfig({ ...env, CHAT_OAUTH_ON_PRESET: "false" })
  expect(csp).toContain("connect-src 'self' https://api.example.test;")
  expect(csp).toContain("frame-src 'self';")
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';")
})

test("只读取容器的公开设置，忽略开发密钥和未列出的变量", () => {
  expect(readPublicEnv({
    CHAT_API_BASE: " https://api.example.test ",
    CHAT_LOGIN_URL: "",
    CHAT_VISION_MODELS: "a, b,",
    CHAT_QUOTA_PER_UNIT: "1000",
    CHAT_API_KEY: "sk-demo",
    OTHER: "x",
  })).toEqual({
    apiBase: "https://api.example.test", loginUrl: "",
    visionModels: ["a", "b"], quotaPerUnit: 1000,
  })
})

test("容器合并配置时，登录页和授权地址分别沿用接口地址或使用填写值", () => {
  const file = {
    apiBase: "/file", loginUrl: "/old-login", oauthBase: "/old-auth",
    oauthEnabled: true, oauthClientId: "chat",
  }
  const origin = "http://localhost"
  const apiBase = "https://api.example.test/new"
  function resolve(env: Record<string, string>) {
    const overrides = readPublicEnv(env)
    const { loginUrl, oauth } = parseSite(mergePublicConfig(file, overrides), origin)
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
  expect(() => readPublicEnv({ CHAT_USD_EXCHANGE_RATE: "seven" })).toThrow(/^CHAT_USD_EXCHANGE_RATE 应为数字。$/)
})

test("语音变量逐项覆盖，留空时保留站点配置", () => {
  const file = { features: { dictation: false, readAloud: true, voiceMode: true } }
  const overrides = readPublicEnv({
    CHAT_DICTATION: "True", CHAT_VOICE_MODE: "false", CHAT_READ_ALOUD: " ",
  })
  expect(overrides).toEqual({ features: { dictation: true, voiceMode: false } })
  expect(mergePublicConfig(file, overrides).features).toEqual({ dictation: true, readAloud: true, voiceMode: false })
  expect(mergePublicConfig({}, readPublicEnv({ CHAT_READ_ALOUD: "true" })))
    .toEqual({ features: { readAloud: true } })
  expect(() => mergePublicConfig({ features: [] }, overrides)).toThrow("features 应为对象。")
  expect(() => readPublicEnv({ CHAT_READ_ALOUD: "secret-value" })).toThrow(/^CHAT_READ_ALOUD 应为 true 或 false。$/)
})

test("工作与编程开关逐项覆盖站点配置，留空沿用，填错只报变量名", () => {
  const file = { features: { work: true, code: true, agents: true, office: true } }
  const overrides = readPublicEnv({ CHAT_WORK_MODE: "false", CHAT_CODE_MODE: " ", CHAT_AGENTS: "FALSE", CHAT_OFFICE_EXPORT: "" })
  expect(overrides).toEqual({ features: { work: false, agents: false } })
  expect(parseSite(mergePublicConfig(file, overrides), "http://localhost").features)
    .toMatchObject({ work: false, code: true, agents: false, office: true })
  expect(() => readPublicEnv({ CHAT_WORK_MODE: "off" })).toThrow(/^CHAT_WORK_MODE 应为 true 或 false。$/)
})

test("OAuth 开关允许显式关闭，不读取客户端密钥", () => {
  const overrides = readPublicEnv({
    CHAT_OAUTH_ENABLED: "TRUE", CHAT_OAUTH_CLIENT_ID: " public-app ", CHAT_OAUTH_CLIENT_SECRET: "ignored",
    CHAT_OAUTH_BASE: " https://auth.example.test ",
  })
  expect(overrides).toEqual({ oauthEnabled: true, oauthBase: "https://auth.example.test", oauthClientId: "public-app" })
  expect(readPublicEnv({ CHAT_OAUTH_ENABLED: "false" })).toEqual({ oauthEnabled: false })
  expect(() => readPublicEnv({ CHAT_OAUTH_ENABLED: "maybe" })).toThrow("CHAT_OAUTH_ENABLED")
})

test("预设 OAuth 开关单独配置，留空沿用站点，错误只显示变量名", () => {
  const file = { oauthEnabled: true, oauthClientId: "chat", oauthOnPreset: true }
  function enabled(value: string) {
    const overrides = readPublicEnv({ CHAT_OAUTH_ON_PRESET: value })
    return parseSite(mergePublicConfig(file, overrides), "http://localhost").oauthOnPreset
  }
  expect(enabled(" ")).toBe(true)
  expect(enabled("false")).toBe(false)
  expect(enabled(" TRUE ")).toBe(true)
  expect(() => enabled("private")).toThrow(/^CHAT_OAUTH_ON_PRESET 应为 true 或 false。$/)
})

test("允许手动修改接口地址需要显式开启，错误只提示变量名", () => {
  expect(readPublicEnv({ CHAT_ALLOW_API_BASE_EDIT: "TRUE" })).toEqual({ allowApiBaseEdit: true })
  expect(readPublicEnv({ CHAT_ALLOW_API_BASE_EDIT: "false" })).toEqual({ allowApiBaseEdit: false })
  expect(() => readPublicEnv({ CHAT_ALLOW_API_BASE_EDIT: "other" })).toThrow("CHAT_ALLOW_API_BASE_EDIT 应为 true 或 false。")
})

test("公开变量可以只关闭合并，不影响手动工作模式", () => {
  const config = mergePublicConfig({ features: { work: true } }, readPublicEnv({ CHAT_UNIFIED: "false" }))
  expect(parseSite(config, "http://localhost").features).toMatchObject({ unified: false, work: true })
})

test("容器默认开启中继，关闭或同源缺上游时剔除手填的中继开关，内网地址不公开", () => {
  const url = "https://example.test/api"
  const enabled = generatedConfig({ CHAT_API_BASE: url })
  expect(enabled.web.imageRelay).toBe(true)
  expect(enabled.relay).toEqual({ upstream: url })
  for (const result of [generatedConfig({}), generatedConfig({ CHAT_API_BASE: url, CHAT_IMAGE_RELAY: "false" })]) {
    expect(result.web).not.toHaveProperty("imageRelay")
    expect(result.relay).toBeUndefined()
  }
  const proxy = generatedConfig({ RELAY_UPSTREAM: "http://private.test:3010/api/" })
  expect(proxy.web.imageRelay).toBe(true)
  expect(proxy.relay.upstream).toBe("http://private.test:3010/api/")
  expect(JSON.stringify(proxy.web)).not.toContain("private.test")
})

test("站点按部署变量开启或停用图像中间预览，默认允许", () => {
  const apiBase = "https://api.example.test"
  for (const flag of [undefined, "true", "false"]) {
    const config = mergePublicConfig({ apiBase }, readPublicEnv({ CHAT_IMAGE_PREVIEW: flag }))
    expect(parseSite(config, apiBase).features.imagePreview).toBe(flag !== "false")
  }
  expect(() => readPublicEnv({ CHAT_IMAGE_PREVIEW: "off" })).toThrow("CHAT_IMAGE_PREVIEW")
})
