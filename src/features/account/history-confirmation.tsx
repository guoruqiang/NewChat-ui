import { useT } from "@/i18n"
import { useEffect, useState } from "react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Switch } from "@/components/ui/switch"
import { readConfig } from "@/features/sync/config"
import { useChatHistory } from "@/runtime/use-chat-history"

export default function HistoryConfirmation({ action, accountId, onClose }: {
  action: "clear" | "logout"
  accountId: string
  onClose(): void
}) {
  const t = useT()
  const { busy, confirm } = useChatHistory(accountId)
  const logout = action === "logout"
  const [removeHistory, setRemoveHistory] = useState(!logout)
  const [processing, setProcessing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [synced, setSynced] = useState(false)
  useEffect(() => { void readConfig(accountId).then(config => setSynced(!!config), () => {}) }, [accountId])

  async function submit() {
    if (processing) return
    setProcessing(true)
    setFailed(false)
    try {
      await confirm(action, removeHistory)
      onClose()
    } catch {
      setFailed(true)
    } finally {
      setProcessing(false)
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => { if (!open && !processing) onClose() }}
    >
      <AlertDialogContent className="w-[calc(100%-2rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle>{logout ? t("退出登录？") : t("清空本机对话记录？")}</AlertDialogTitle>
          <AlertDialogDescription>
            {removeHistory
              ? t("将删除当前账号在此浏览器中的全部对话、页面、定时检查、项目、附件、记忆和用量记录，删除后无法恢复。")
              : t("本机对话记录将保留。下次使用相同的账号和登录方式登录时，可以继续查看。")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {logout && (
          <label className="flex items-center justify-between gap-2 text-sm">
            {t("同时清空本机对话记录")}
            <Switch checked={removeHistory} onCheckedChange={setRemoveHistory} disabled={processing} />
          </label>
        )}
        {synced && removeHistory && (
          <p className="text-muted-foreground text-sm">{t("会先停用本机的同步。网盘里的数据和其他设备上的记录保留。")}</p>
        )}
        {busy && removeHistory && (
          <p role="status" className="text-muted-foreground text-sm">{t("请等会话加载或生成结束后再清空。")}</p>
        )}
        {failed && (
          <p role="alert" className="text-destructive text-sm">{t("操作未完成，请检查浏览器存储权限后重试。")}</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={processing}>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction
            variant={removeHistory ? "destructive" : "default"}
            disabled={processing || (busy && removeHistory)}
            onClick={submit}
          >
            {processing ? t("处理中…") : !logout ? t("确认清空") : removeHistory ? t("清空并退出") : t("确认退出")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
