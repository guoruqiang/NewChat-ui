import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readFlag, readPublicEnv } from "../scripts/public-env.ts"
import { readPublicConfig } from "../scripts/public-config.ts"
import { parseSite } from "../src/config/site.ts"

// Resolve relative paths for validation only. Browsers use their own origin.
const local = "https://chat.invalid"
const settings = readPublicConfig("dist/config.json", readPublicEnv(process.env))
const site = parseSite(settings, local)

function extraOrigin(name) {
  const value = process.env[name]?.trim()
  if (!value) return
  const url = URL.parse(value)
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${name} must be an HTTP(S) origin.`)
  }
  return url.origin
}

// New API 可能部署在子路径下，保留路径。报错只写变量名，不写值。
function relayUpstream() {
  const value = process.env.RELAY_UPSTREAM?.trim()
  if (!value) return new URL(site.apiBase).origin === local ? undefined : site.apiBase
  const url = URL.parse(value)
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("RELAY_UPSTREAM must be an HTTP(S) address.")
  }
  return url.href
}

function allowedSources(...urls) {
  const sources = new Set(["'self'"])
  for (const url of urls) {
    if (!url) continue
    const { origin } = new URL(url)
    if (origin !== local) sources.add(origin)
  }
  return [...sources].join(" ")
}

const ancestors = `frame-ancestors ${allowedSources(extraOrigin("CONSOLE_ORIGIN"))}`
const policy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  `connect-src ${allowedSources(site.apiBase, site.oauth?.base, extraOrigin("API_ORIGIN"))}`,
  site.oauthOnPreset ? `frame-src ${allowedSources(site.oauth.base)}` : "frame-src 'self'",
  "worker-src 'self'",
  ancestors,
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ")

const config = {
  directoryListing: false,
  cleanUrls: false,
  // SPA routes include /oauth/callback. Missing assets must still return 404.
  rewrites: [{ source: "/:route([^.]+)?", destination: "/index.html" }],
  headers: [
    { source: "**", headers: [
      { key: "Cache-Control", value: "no-store" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Content-Security-Policy", value: policy },
    ] },
    { source: "widget.html", headers: [
      { key: "X-DNS-Prefetch-Control", value: "off" },
      { key: "Content-Security-Policy", value: "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts; " + ancestors },
    ] },
    { source: "runner.html", headers: [
      { key: "X-DNS-Prefetch-Control", value: "off" },
      { key: "Content-Security-Policy", value: "default-src 'none'; script-src 'unsafe-inline' data: 'wasm-unsafe-eval'; worker-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts; " + ancestors },
    ] },
    { source: "assets/**", headers: [
      { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
    ] },
    // Icons have stable filenames and a one-day cache lifetime.
    { source: "{favicon.ico,favicon-32.png,icon-192.png,apple-touch-icon.png}", headers: [
      { key: "Cache-Control", value: "public, max-age=86400" },
    ] },
    { source: "**/*.bcmap", headers: [
      { key: "Content-Type", value: "application/octet-stream" },
    ] },
  ],
}

// 图片中继默认开启，只有容器能开。静态站点的配置里没有这个字段，浏览器会直连。
const relayFile = join(tmpdir(), "relay.json")
rmSync(relayFile, { force: true })
delete settings.imageRelay
if (readFlag("CHAT_IMAGE_RELAY") !== false) {
  const upstream = relayUpstream()
  if (upstream) {
    settings.imageRelay = true
    writeFileSync(relayFile, JSON.stringify({ upstream }))
  } else console.warn("图片中继未启用。apiBase 是同源路径，请用 RELAY_UPSTREAM 填写 New API 的地址。")
}

writeFileSync("web/config.json", JSON.stringify(settings))
writeFileSync(join(tmpdir(), "serve.json"), JSON.stringify(config))
