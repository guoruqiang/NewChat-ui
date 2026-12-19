import { useState, type ReactNode } from "react"
import { useAuiEvent } from "@assistant-ui/react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ConfirmContext, type ContextNotice } from "./use-context-check"

export function ContextConfirm({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ContextNotice>()
  useAuiEvent("threads.selectionChanged", () => setPending(undefined))
  return (
    <ConfirmContext.Provider value={setPending}>
      {children}
      {pending && (
        <AlertDialog open onOpenChange={open => { if (!open) setPending(undefined) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{pending.send ? "上下文过长" : "无法读取项目资料"}</AlertDialogTitle>
              <AlertDialogDescription>{pending.message}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              {pending.send && (
                <AlertDialogAction onClick={() => { setPending(undefined); pending.send?.() }}>仍然发送</AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </ConfirmContext.Provider>
  )
}
