import { useLanguage, useT } from "@/i18n"
import { en } from "./en"
import { zhCN } from "./zh-CN"

export type Terms = { intro: string; sections: { title: string; text: string[] }[] }

export function TermsText() {
  const t = useT()
  const { intro, sections } = useLanguage() === "en" ? en : zhCN
  return (
    <div role="region" aria-label={t("用户协议")} tabIndex={0}
      className="grid min-h-0 gap-4 overflow-y-auto overscroll-contain pr-1 text-sm leading-6 outline-none">
      <p>{intro}</p>
      {sections.map(({ title, text }, index) => (
        <section key={title} className="grid gap-1">
          <h3 className="font-medium">{index + 1}. {title}</h3>
          {text.map(paragraph => <p key={paragraph} className="text-muted-foreground">{paragraph}</p>)}
        </section>
      ))}
    </div>
  )
}
