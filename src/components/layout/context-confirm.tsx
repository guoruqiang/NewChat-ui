import { useT } from "@/i18n"
import { useState, type ReactNode } from "react"
import { useAuiEvent } from "@assistant-ui/react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ConfirmContext, type ContextNotice } from "./use-context-check"

export function ContextConfirm({ children }: { children: ReactNode }) {
  const t = useT()
  const [pending, setPending] = useState<ContextNotice>()
  useAuiEvent("threads.selectionChanged", () => setPending(undefined))
  return (
    <ConfirmContext.Provider value={setPending}>
      {children}
      {pending && (
        <AlertDialog open onOpenChange={open => { if (!open) setPending(undefined) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{pending.send ? t("上下文过长") : t(pending.error)}</AlertDialogTitle>
              <AlertDialogDescription>{pending.send
                ? t("本次约有 {count} 个字符，超过当前模型设置的 {limit} 个字符。发送可能失败，可以减少上下文条数或附件后再试。", {
                  count: pending.count, limit: pending.limit,
                })
                : t("请检查浏览器的本机存储权限后再试。")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
              {pending.send && (
                <AlertDialogAction onClick={() => { setPending(undefined); pending.send?.() }}>{t("仍然发送")}</AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </ConfirmContext.Provider>
  )
}
