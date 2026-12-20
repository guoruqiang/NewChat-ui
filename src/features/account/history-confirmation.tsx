import { useState } from "react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Switch } from "@/components/ui/switch"
import { useChatHistory } from "@/runtime/use-chat-history"

export default function HistoryConfirmation({ action, accountId, onClose }: {
  action: "clear" | "logout"
  accountId: string
  onClose(): void
}) {
  const { busy, confirm } = useChatHistory(accountId)
  const logout = action === "logout"
  const [removeHistory, setRemoveHistory] = useState(!logout)
  const [processing, setProcessing] = useState(false)
  const [failed, setFailed] = useState(false)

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
          <AlertDialogTitle>{logout ? "退出登录？" : "清空本机对话记录？"}</AlertDialogTitle>
          <AlertDialogDescription>
            {removeHistory
              ? "将删除当前账号在此浏览器中的全部对话、项目和附件，删除后无法恢复。"
              : "本机对话记录将保留。下次使用相同的账号和登录方式登录时，可以继续查看。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {logout && (
          <label className="flex items-center justify-between gap-2 text-sm">
            同时清空本机对话记录
            <Switch checked={removeHistory} onCheckedChange={setRemoveHistory} disabled={processing} />
          </label>
        )}
        {busy && removeHistory && (
          <p role="status" className="text-muted-foreground text-sm">请等会话加载或生成结束后再清空。</p>
        )}
        {failed && (
          <p role="alert" className="text-destructive text-sm">操作未完成，请检查浏览器存储权限后重试。</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={processing}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant={removeHistory ? "destructive" : "default"}
            disabled={processing || (busy && removeHistory)}
            onClick={submit}
          >
            {processing ? "处理中…" : !logout ? "确认清空" : removeHistory ? "清空并退出" : "确认退出"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
