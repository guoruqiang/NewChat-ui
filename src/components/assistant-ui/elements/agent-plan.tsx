import { CheckIcon, Loader2Icon } from "lucide-react"
import { translate, useT } from "@/i18n"
import type { Phase, Step } from "@/runtime/tasks/state"
import { mono } from "./surfaces"

export const phases = {
  waiting: "等待中", running: "执行中", input: "等待你答复", paused: "已暂停", interrupted: "已中断",
  completed: "已完成", failed: "失败", cancelled: "已取消",
} as const satisfies Record<Phase, string>

export function stepProgress(done: number, total: number) {
  return total === 1 ? translate("{done}/1 步", { done }) : translate("{done}/{total} 步", { done, total })
}

// 计划可以修订，完成数量来自有结果的步骤，不能用当前索引推断前面全部成功。
// 任务已完成时，模型没有更新的步骤只列名称，不显示进度，也不冒充已完成。
export function AgentPlan({ steps, running, finished = false }: { steps: Step[]; running: boolean; finished?: boolean }) {
  const t = useT()
  const done = steps.filter(s => s.phase === "completed").length
  const label = stepProgress(done, steps.length)
  const partial = finished && done < steps.length
  return (
    <div data-slot="agent-plan" className="flex w-full max-w-sm flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-[13.5px] font-medium">{t("任务计划")}</span>
        {!partial && <span className={mono + " text-muted-foreground tabular-nums"}>{label}</span>}
      </div>
      {!partial && <div role="progressbar" aria-label={t("任务计划")} aria-valuemin={0} aria-valuemax={steps.length}
        aria-valuenow={done} aria-valuetext={label}
        className="bg-foreground/[0.06] inset-ring-border h-[3px] w-full overflow-hidden rounded-full inset-ring forced-colors:outline">
        <span aria-hidden className="bg-foreground/80 block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none"
          style={{ width: done / steps.length * 100 + "%" }} />
      </div>}
      <ul className="flex flex-col gap-2.5">
        {steps.map(step => (
          <li key={step.id} className="flex items-center gap-2.5 text-[13.5px]">
            <span className="flex size-4 shrink-0 items-center justify-center">
              {step.phase === "completed" ? <CheckIcon aria-hidden className="text-muted-foreground size-3.5" />
                : running && step.phase === "running" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
                : <span aria-hidden className="bg-foreground/15 inset-ring-border size-1.5 rounded-full inset-ring" />}
            </span>
            <span className="min-w-0 flex-1">{step.title}</span>
            {(!finished || step.phase === "completed" || step.phase === "failed") &&
              <span className="text-muted-foreground text-xs">{t(phases[step.phase])}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
