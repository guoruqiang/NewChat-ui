import { useContextUsage } from "@/components/layout/use-context-check"
import { useT } from "@/i18n"
import { TooltipIconButton } from "./tooltip-icon-button"

const radius = (18 - 2.5) / 2
const circumference = 2 * Math.PI * radius

export function ContextUsage({ instructions }: { instructions?: string }) {
  const t = useT()
  const { used, limit } = useContextUsage(instructions)
  const fraction = Math.min(used / limit, 1)
  return <TooltipIconButton type="button" side="top" tooltip={t("约 {used} / {limit} 字符", { used, limit })}
    data-slot="context-display-trigger" className="text-muted-foreground h-9 w-6 shrink-0 rounded-md p-0">
    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 18 18" fill="none" strokeWidth={2.5} className="size-[18px] -rotate-90">
      <circle cx={9} cy={9} r={radius} className="stroke-border" />
      <circle cx={9} cy={9} r={radius} strokeLinecap="round" strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - fraction)} stroke="currentColor"
        className={fraction === 1 ? "text-destructive" : "transition-[stroke-dashoffset,stroke] duration-300"} />
    </svg>
  </TooltipIconButton>
}
