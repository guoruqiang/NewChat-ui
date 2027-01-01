import { useT } from "@/i18n"
import { Suspense, useState } from "react"
import { site } from "@/config/site"
import { lazyPart } from "@/lib/lazy"

const TermsDialog = lazyPart(() => import("@/features/terms/terms-dialog"))

declare const __APP_VERSION__: string

export default function AboutSettings() {
  const t = useT()
  const [terms, setTerms] = useState(false)
  const link = (label: string, href: string) => (
    <a className="underline" href={href} target="_blank" rel="noopener noreferrer">{label}</a>
  )
  return (
    <div className="divide-y">
      <div className="flex items-baseline justify-between gap-2 py-4">
        <h3 className="font-medium">{site.name}</h3>
        <span className="text-muted-foreground tabular-nums">{t("版本 {version}", { version: __APP_VERSION__ })}</span>
      </div>
      <div className="text-muted-foreground flex flex-wrap gap-x-5 gap-y-2 py-4 text-sm">
        {link(t("MIT 协议"), "/license.txt")}
        {link(t("第三方许可"), "/third-party-licenses.txt")}
        {site.termsUrl ? link(t("用户协议"), site.termsUrl)
          : <button type="button" className="underline" onClick={() => setTerms(true)}>{t("用户协议")}</button>}
      </div>
      {terms && <Suspense><TermsDialog onClose={() => setTerms(false)} /></Suspense>}
    </div>
  )
}
