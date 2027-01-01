import { useT } from "@/i18n"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { TermsText } from "./terms-text"

export default function TermsDialog({ onClose }: { onClose(): void }) {
  const t = useT()
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader><DialogTitle>{t("用户协议")}</DialogTitle></DialogHeader>
        <TermsText />
      </DialogContent>
    </Dialog>
  )
}
