import { CheckIcon, Loader2Icon, XIcon } from "lucide-react"
import { phases } from "@/components/assistant-ui/elements/agent-plan"
import { mono, paper } from "@/components/assistant-ui/elements/surfaces"
import { useT } from "@/i18n"
import type { Step } from "@/runtime/tasks/state"

export function ResearchReport({ steps, running, progress }: { steps: Step[]; running: boolean; progress: string }) {
  const t = useT()
  return <div data-slot="research-report" className={paper + " flex w-full max-w-sm flex-col gap-3 rounded-2xl p-4"}>
    <div className="flex flex-col gap-1">
      <span className="text-[13.5px] font-medium">{t("深度研究")}</span>
      <span className={mono + " text-muted-foreground tabular-nums"}>{progress}</span>
    </div>
    <ol className="flex flex-col">
      {steps.map(step => <li key={step.id} className="border-foreground/[0.06] flex items-center gap-2 border-t py-2 first:border-t-0 first:pt-0">
        <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
          {step.phase === "completed" ? <CheckIcon className="text-muted-foreground size-3" />
            : step.phase === "failed" ? <XIcon className="text-destructive size-3" />
            : running && step.phase === "running" ? <Loader2Icon className="size-3 animate-spin text-blue-500 motion-reduce:animate-none dark:text-blue-400" />
            : <span className="bg-foreground/15 size-1.5 rounded-full" />}
        </span>
        <span className="min-w-0 flex-1 text-[13px] wrap-anywhere">{step.title}</span>
        <span className={mono + " text-muted-foreground shrink-0"}>{t(phases[step.phase])}</span>
      </li>)}
    </ol>
  </div>
}
