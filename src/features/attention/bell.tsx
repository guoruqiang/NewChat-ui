import { BellIcon } from "lucide-react"
import { Suspense, useState } from "react"
import { lazyPart } from "@/lib/lazy"
import { useT } from "@/i18n"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useInbox } from "./store"

const Inbox = lazyPart(() => import("./inbox"))

export function Bell({ onNavigate }: { onNavigate?(): void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { count, rows } = useInbox()
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="relative size-8" />}
      aria-label={t("任务提醒")} title={t("任务提醒")} aria-description={count ? t("待处理对话 · {n}", { n: count }) : undefined}>
      <BellIcon className="size-4" />
      {count > 0 && <span className="absolute top-1 right-1 size-2 rounded-full bg-blue-500" />}
    </DropdownMenuTrigger>
    {open && <Suspense><Inbox rows={rows} onNavigate={onNavigate} /></Suspense>}
  </DropdownMenu>
}
