import "./app/render-channel"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { initLanguage, translate } from "./i18n"
import App from "./app/App"
import { Crash } from "./components/layout/crash"
import { unregisterLegacyWorker } from "./app/legacy-worker"
import { configureSite, site } from "./config/site"
import { authStore, completeOAuth, isAuthorizingPreset, redirectToOAuth } from "./features/auth/auth-store"
import { handlePresetFrame, takeOAuthCallback } from "./features/auth/oauth"
import { parseHash } from "./features/auth/parse-hash"
import { TermsGate } from "./features/terms/gate"

const root = createRoot(document.getElementById("root")!)
const app = <StrictMode><Crash><TermsGate><App /></TermsGate></Crash></StrictMode>
const authorizing = () => <p role="status" className="grid min-h-dvh place-items-center">{translate("正在完成授权登录…")}</p>
function start(hash: string, autoLogin = false) {
  const login = authStore.bootstrap(hash)
  if (isAuthorizingPreset() || autoLogin) root.render(authorizing())
  void login.then(
    async (session) => {
      if (autoLogin && !session && await redirectToOAuth("replace")) return
      if (!isAuthorizingPreset()) root.render(app)
    },
    // 普通 HTTP 地址下，浏览器不提供登录和保存记录所需的接口。
    () => root.render(<p role="alert">{translate(window.isSecureContext
      ? "无法读取登录信息，请检查浏览器的本机存储权限后刷新。" : "请改用 HTTPS 地址打开本站，普通 HTTP 地址无法登录。")}</p>),
  )
}

async function init() {
  // 在请求配置前移除地址栏里的登录片段，等拿到可信的 API 根地址后再校验。
  const callback = takeOAuthCallback()
  if (handlePresetFrame(callback)) return
  // Consume the link once and discard any supplied query string or login fragment.
  const autoLogin = location.pathname === "/auto_login" || location.pathname === "/auto_login/"
  if (autoLogin) history.replaceState(history.state, "", "/")
  const hash = location.hash
  if (parseHash(hash, "").kind !== "none") {
    history.replaceState(history.state, "", location.pathname + location.search)
  }
  await initLanguage()
  try {
    const response = await fetch("/config.json", {
      cache: "no-store", credentials: "omit", redirect: "error", mode: "same-origin",
    })
    if (!response.ok) throw new Error()
    configureSite(await response.json(), location.origin)
    document.title = site.name
  } catch {
    root.render(<p role="alert">{translate("无法加载站点配置，请检查 config.json 的内容和访问权限。")}</p>)
    return
  }
  if (callback) {
    root.render(authorizing())
    await completeOAuth(callback)
    root.render(app)
  } else {
    start(location.hash || hash, autoLogin && !!site.oauth)
  }
  if (site.cleanupLegacyWorker) void unregisterLegacyWorker()
  window.addEventListener("hashchange", () => {
    if (parseHash(location.hash, site.apiBase).kind !== "none") start(location.hash)
  })
}

void import("./app/visual-viewport")
void init()
