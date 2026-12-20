import { countLabel, useT } from "@/i18n"
import { useAuiState } from "@assistant-ui/react"
import type { RefObject } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CurrentAssistant } from "@/features/assistants/assistant-picker"
import type { OAuthProfile } from "@/lib/types"

type AccountDetailsProps = {
  section: "个人资料" | "使用指南" | "键盘快捷键"
  apiBase: string
  profile?: OAuthProfile
  finalFocus: RefObject<HTMLButtonElement | null>
  onClose(): void
}

export function ProfileFields({ profile }: { profile: OAuthProfile }) {
  const t = useT()
  return (
    <>
      <dt>{t("用户名")}</dt><dd>{profile.preferred_username ?? profile.name ?? t("未提供")}</dd>
      <dt>{t("用户 ID")}</dt><dd>{profile.sub}</dd>
      <dt>{t("邮箱")}</dt><dd>{profile.email ?? t("未提供")}</dd>
    </>
  )
}

function Profile({ apiBase, profile }: Pick<AccountDetailsProps, "apiBase" | "profile">) {
  const t = useT()
  const model = useAuiState(s => s.modelContext.modelName)
  const count = useAuiState(s => s.threads.threadIds.length)
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-4 text-right wrap-anywhere [&_dt]:text-muted-foreground [&_dt]:text-left">
      {profile && <ProfileFields profile={profile} />}
      <dt>{t("当前服务")}</dt><dd>{new URL(apiBase).host}</dd>
      <dt>{t("当前模型")}</dt><dd>{model || t("尚未选择")}</dd>
      <dt>{t("助手")}</dt><dd><CurrentAssistant /></dd>
      <dt>{t("本机对话")}</dt><dd>{countLabel(count, "1 条", "{n} 条")}</dd>
    </dl>
  )
}

export default function AccountDetails({ section, apiBase, profile, finalFocus, onClose }: AccountDetailsProps) {
  const t = useT()
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent finalFocus={finalFocus} className="max-h-[90dvh] overflow-y-auto rounded-2xl p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(section)}</DialogTitle>
          <DialogDescription className="sr-only">{t("当前账户的{section}", { section: t(section) })}</DialogDescription>
        </DialogHeader>
        {section === "个人资料" ? (
          <Profile apiBase={apiBase} profile={profile} />
        ) : section === "键盘快捷键" ? (
          <dl className="grid grid-cols-[1fr_auto] items-center gap-3 [&_kbd]:rounded-md [&_kbd]:border [&_kbd]:bg-muted [&_kbd]:px-2 [&_kbd]:py-1 [&_kbd]:text-xs">
            <dt>{t("发送消息")}</dt><dd><kbd>Enter</kbd></dd>
            <dt>{t("输入换行")}</dt><dd><kbd>Shift</kbd> + <kbd>Enter</kbd></dd>
            <dt>{t("关闭菜单或弹窗")}</dt><dd><kbd>Esc</kbd></dd>
          </dl>
        ) : (
          <dl className="space-y-3 leading-6 [&_dt]:font-medium [&_dd]:text-muted-foreground">
            <div><dt>{t("上传图片和文件")}</dt><dd>{t("点击输入框左侧的加号选择文件。使用支持图片的模型时，也可以粘贴图片或拖入输入框。")}</dd></div>
            <div><dt>{t("调整回答方式")}</dt><dd>{t("打开「个性化」，选择助手或填写系统提示词。保存后从下一条消息起生效。")}</dd></div>
            <div><dt>{t("思考和工具")}</dt><dd>{t("在输入框右侧调整思考强度。点加号选择搜索网页、创建图像或本机工具。可在「设置 → 模型」中按渠道调整接口与能力。")}</dd></div>
            <div><dt>{t("项目与资料")}</dt><dd>{t("侧栏中点击「项目」旁的加号。项目内每次提问都会附带项目指令和资料。要复用单个文件，可从资料库加入对话。")}</dd></div>
            <div><dt>{t("备份对话")}</dt><dd>{t("对话保存在当前浏览器中。换设备前，在「设置 → 数据」中导出全部对话，再到新设备导入。")}</dd></div>
          </dl>
        )}
      </DialogContent>
    </Dialog>
  )
}
