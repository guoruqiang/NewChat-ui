import { useT } from "@/i18n"
import { site } from "@/config/site"
import notices from "../../../THIRD_PARTY_NOTICES.md?raw"

declare const __APP_VERSION__: string

export default function AboutSettings() {
  const t = useT()
  return (
    <div className="divide-y">
      <div className="flex items-baseline justify-between gap-2 py-4">
        <h3 className="font-medium">{site.name}</h3>
        <span className="text-muted-foreground tabular-nums">{t("版本 {version}", { version: __APP_VERSION__ })}</span>
      </div>
      <p className="py-4 leading-6">
        {t("通过 New API 与模型对话，使用助手和项目整理资料。对话、项目和附件保存在当前浏览器中，换设备前可在「数据」中导出备份。")}
      </p>
      <details className="py-4">
        <summary className="cursor-pointer font-medium">{t("开源许可与第三方声明")}</summary>
        <pre className="bg-muted mt-3 rounded-xl p-4 font-sans text-xs leading-5 wrap-anywhere whitespace-pre-wrap">{notices}</pre>
      </details>
    </div>
  )
}
