import { writeFileSync } from "node:fs"

// 只把部署方指定的源加入 CSP，默认仅允许同源请求和嵌入。
function allowedSources(value) {
  return value ? `'self' ${new URL(value).origin}` : "'self'"
}

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  `connect-src ${allowedSources(process.env.API_ORIGIN)}`,
  "worker-src 'self'",
  `frame-ancestors ${allowedSources(process.env.CONSOLE_ORIGIN)}`,
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ")

const config = {
  directoryListing: false,
  // 只回退页面路由，缺失的脚本和配置文件仍返回 404。
  rewrites: [{ source: "/:route([^.]+)?", destination: "/index.html" }],
  headers: [
    { source: "**", headers: [
      { key: "Cache-Control", value: "no-store" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Content-Security-Policy", value: policy },
    ] },
    { source: "assets/**", headers: [
      { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
    ] },
    // 站点图标的文件名不带哈希，缓存一天，更换后最迟一天生效。
    { source: "{favicon.ico,favicon-32.png,icon-192.png,apple-touch-icon.png}", headers: [
      { key: "Cache-Control", value: "public, max-age=86400" },
    ] },
    { source: "**/*.bcmap", headers: [
      { key: "Content-Type", value: "application/octet-stream" },
    ] },
  ],
}

writeFileSync("/tmp/serve.json", JSON.stringify(config))
