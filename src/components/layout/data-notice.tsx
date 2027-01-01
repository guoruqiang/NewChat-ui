import { useT } from "@/i18n"
import { site } from "@/config/site"

export function DataNotice() {
  const t = useT()
  return (
    <section className="grid gap-2 border-b py-4">
      <h3 className="font-medium">{t("数据保存在哪里")}</h3>
      <div className="text-muted-foreground grid gap-2 text-sm leading-5">
        <p>{t("对话、文件和项目保存在当前浏览器中，云端不存储。清除浏览器数据、更换浏览器或设备后，记录不会自动恢复。")}{site.sync ? t("请定期导出备份，或自行配置同步。") : t("请定期导出备份。")}</p>
        <p>{t("API 密钥保存在当前浏览器，退出登录时删除。")}</p>
        <p>{t("提问时，相关内容会发送给模型服务处理。")}{site.backend && t("回答由本站代为接收并加密暂留，送达你的浏览器后立即清理，未取走的最长保留 1 小时，所以中途关闭网页也能补回。")}</p>
      </div>
    </section>
  )
}
