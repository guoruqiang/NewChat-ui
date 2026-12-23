import { useT } from "@/i18n"
import { site } from "@/config/site"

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
      <div className="flex flex-wrap items-baseline justify-between gap-2 py-4">
        <p>{t("本项目采用 MIT 协议开源，感谢 assistant-ui 等开源项目。")}</p>
        <a className="text-muted-foreground text-sm underline" href="/third-party-licenses.txt" target="_blank" rel="noopener noreferrer">{t("第三方许可")}</a>
      </div>
    </div>
  )
}
