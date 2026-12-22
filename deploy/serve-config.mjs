import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readPublicEnv } from "../scripts/public-env.ts"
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
      { key: "Content-Security-Policy", value: "default-src 'none'; script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'; worker-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts; " + ancestors },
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

writeFileSync("web/config.json", JSON.stringify(settings))
writeFileSync(join(tmpdir(), "serve.json"), JSON.stringify(config))
