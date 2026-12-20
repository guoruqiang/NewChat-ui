import { useT } from "@/i18n"
import { lazy, Suspense, useState } from "react"
import { useAuiEvent } from "@assistant-ui/react"
import { CalculatorIcon, CheckIcon, GlobeIcon, ImageIcon, PencilIcon, XIcon } from "lucide-react"
import {
  DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { useTools } from "@/lib/chat-options"
import { useProjects } from "@/lib/projects"

const ProjectDialog = lazy(() => import("@/components/layout/project-dialog"))

const modes = {
  web_search: { icon: GlobeIcon, title: "搜索网页" },
  image_generation: { icon: ImageIcon, title: "创建图像" },
  local: { icon: CalculatorIcon, title: "本机工具" },
} as const

export function ToolItems() {
  const t = useT()
  const { required, enabled, choose } = useTools()
  const keys = (Object.keys(modes) as (keyof typeof modes)[]).filter(key => enabled[key])
  if (!keys.length) return null
  return (
    <DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="px-3">{t("本次必用")}{keys.length > 1 && t(" · 可多选")}</DropdownMenuLabel>
      {keys.map(key => {
        const { icon: Icon, title } = modes[key]
        const selected = required.includes(key)
        return (
          <DropdownMenuItem key={key} onClick={() => choose(key, !selected)}>
            <Icon />{t(title)}{selected && <CheckIcon className="ml-auto" />}
          </DropdownMenuItem>
        )
      })}
      <DropdownMenuSeparator />
    </DropdownMenuGroup>
  )
}

export function ComposerMode() {
  const t = useT()
  const { required, choose, reset } = useTools()
  useAuiEvent("composer.send", ({ messageId }) => { if (!messageId) reset() })
  const { current } = useProjects()
  const [editing, edit] = useState(false)
  if (!required.length && !current) return null
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm">
      {current && <button type="button" className="bg-muted flex max-w-full items-center gap-1 rounded-full px-3 py-1"
        onClick={() => edit(true)} title={t("项目设置")}>
        <span className="truncate">{current.name}{current.review ? t(" · 核对后启用资料") : ""}</span>
        <PencilIcon className="size-3.5 shrink-0" />
      </button>}
      {required.map(key => {
        const { icon: Icon, title } = modes[key]
        return <button key={key} type="button" aria-label={t("关闭{tool}", { tool: t(title) })} onClick={() => choose(key, false)}
          title={t("本次必用{tool}，点击取消", { tool: t(title) })}
          className="flex items-center gap-1 rounded-full bg-blue-500/10 px-3 py-1 text-blue-600 dark:text-blue-300">
          <Icon className="size-4" />{t(title)}<XIcon className="size-3.5" />
        </button>
      })}
      {editing && current && <Suspense><ProjectDialog project={current} onClose={() => edit(false)} /></Suspense>}
    </div>
  )
}
