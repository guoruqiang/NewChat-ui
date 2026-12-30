import { useT } from "@/i18n"
import { Suspense, useState } from "react"
import { lazyPart } from "@/lib/lazy"
import { useAuiEvent } from "@assistant-ui/react"
import { BookOpenIcon, CodeXmlIcon, BriefcaseBusinessIcon, MessageSquareIcon, CalculatorIcon, CheckIcon, GlobeIcon, ImageIcon, PencilIcon, XIcon } from "lucide-react"
import {
  DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { useFeature, useTaskMode, useTools } from "@/lib/chat-options"
import { useProjects } from "@/lib/projects"

const ImageOptions = lazyPart(() => import("./image-options"))
const ProjectDialog = lazyPart(() => import("@/components/layout/project-dialog"))

const modes = {
  web_search: { icon: GlobeIcon, title: "搜索网页" },
  image_generation: { icon: ImageIcon, title: "创建图像" },
  local: { icon: CalculatorIcon, title: "本机工具" },
} as const

export function ModeItems() {
  const t = useT()
  const { work, code, unified, selected, choose, running, issue } = useTaskMode()
  // 已在用的模式要能退出，不能用的模式说明原因。
  const blocked = (mode: string) => running || !!issue && selected !== mode
  const reason = issue && <span className="text-muted-foreground text-xs">{t(issue)}</span>
  if (unified) return code && <DropdownMenuCheckboxItem checked={selected === "code"} disabled={blocked("code")}
    className="min-h-9 gap-2.5 rounded-lg pl-3" closeOnClick onCheckedChange={on => choose(on ? "code" : undefined)}>
    <CodeXmlIcon />{t("编程")}{reason}
  </DropdownMenuCheckboxItem>
  if (!work && !code) return null
  return <DropdownMenuGroup>
    <DropdownMenuRadioGroup value={selected ?? "chat"} aria-label={t("对话模式")}
      onValueChange={mode => choose(mode === "work" || mode === "code" ? mode : undefined)}>
      <DropdownMenuRadioItem value="chat" disabled={running} closeOnClick className="min-h-9 gap-2.5 rounded-lg pl-3">
        <MessageSquareIcon />{t("聊天")}
      </DropdownMenuRadioItem>
      {work && <DropdownMenuRadioItem value="work" disabled={blocked("work")} closeOnClick className="min-h-9 gap-2.5 rounded-lg pl-3">
        <BriefcaseBusinessIcon />{t("工作")}
      </DropdownMenuRadioItem>}
      {code && <DropdownMenuRadioItem value="code" disabled={blocked("code")} closeOnClick className="min-h-9 gap-2.5 rounded-lg pl-3">
        <CodeXmlIcon />{t("编程")}
      </DropdownMenuRadioItem>}
    </DropdownMenuRadioGroup>
    {(running || issue) && <DropdownMenuLabel className="px-3">
      {t(running ? "请先停止当前回复再切换模式。" : issue!)}</DropdownMenuLabel>}
  </DropdownMenuGroup>
}

export function ToolItems() {
  const t = useT()
  const { required, enabled, choose, image } = useTools()
  const { research, canResearch, toggleResearch, searchLabel } = useTaskMode()
  const keys = (Object.keys(modes) as (keyof typeof modes)[]).filter(key => enabled[key])
  if (!keys.length) return null
  const once = keys.filter(key => key !== "image_generation" || !image.available)
  return (
    <>
      {canResearch && <DropdownMenuCheckboxItem className="min-h-9 gap-2.5 rounded-lg pl-3"
        checked={research} closeOnClick onCheckedChange={toggleResearch}>
        <BookOpenIcon />{t("深度研究")}<span className="text-muted-foreground text-xs">{t(searchLabel)}</span>
      </DropdownMenuCheckboxItem>}
      {image.available && <DropdownMenuCheckboxItem className="min-h-9 gap-2.5 rounded-lg pl-3"
        checked={image.active} closeOnClick onCheckedChange={on => image.choose(on)}>
        <ImageIcon />{t("创建图像")}
      </DropdownMenuCheckboxItem>}
      {!!once.length && <DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="px-3">{t("本次必用")}{once.length > 1 && t(" · 可多选")}</DropdownMenuLabel>
        {once.map(key => {
          const { icon: Icon, title } = modes[key]
          // 深度研究本来就要联网，不必再选一次。退出研究后恢复原来的选择。
          const included = research && key === "web_search"
          const selected = required.includes(key)
          return (
            <DropdownMenuItem key={key} disabled={included} onClick={() => choose(key, !selected)}>
              <Icon />{t(title)}{included ? <span className="text-muted-foreground text-xs">{t("深度研究已包含")}</span>
                : selected && <CheckIcon className="ml-auto" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>}
      <DropdownMenuSeparator />
    </>
  )
}

export function ComposerMode() {
  const t = useT()
  const { required, choose, reset, image } = useTools()
  useAuiEvent("composer.send", ({ messageId }) => { if (!messageId) reset() })
  const { current } = useProjects()
  const [editing, edit] = useState(false)
  const mode = useTaskMode()
  const [agents] = useFeature("agents")
  const selected = image.active || mode.automatic ? undefined : mode.selected
  const badges = mode.research ? required.filter(key => key !== "web_search") : required
  if (!badges.length && !current && !selected && !mode.research && !image.active) return null
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm">
      {current && <button type="button" className="bg-muted flex max-w-full items-center gap-1 rounded-full px-3 py-1"
        onClick={() => edit(true)} title={t("项目设置")}>
        <span className="truncate">{current.name}{current.review ? t(" · 核对后启用资料") : ""}</span>
        <PencilIcon className="size-3.5 shrink-0" />
      </button>}
      {image.active && <Suspense><ImageOptions close={() => image.choose(false)} /></Suspense>}
      {mode.research && <button type="button" aria-label={t("取消深度研究")} aria-pressed="true" aria-description={t(mode.searchLabel)} onClick={mode.toggleResearch}
        className="flex items-center gap-1 rounded-full bg-blue-500/10 px-3 py-1 text-blue-600 dark:text-blue-300">
        <BookOpenIcon className="size-4" />{t("深度研究")} · {t(mode.searchLabel)}<XIcon className="size-3.5" />
      </button>}
      {!mode.research && selected && <button type="button" aria-label={mode.running ? t("请先停止当前回复再切换模式。") : t("返回聊天")}
        title={mode.running ? t("请先停止当前回复再切换模式。") : t("返回聊天")} aria-disabled={mode.running}
        onClick={mode.clear}
        className="flex items-center gap-1 rounded-full bg-blue-500/10 px-3 py-1 text-blue-600 dark:text-blue-300">
        {selected === "code" ? <><CodeXmlIcon className="size-4" />{t("编程")}</> :
          <><BriefcaseBusinessIcon className="size-4" />{t("工作")}</>}<XIcon className="size-3.5" />
      </button>}
      {badges.map(key => {
        const { icon: Icon, title } = modes[key]
        return <button key={key} type="button" aria-label={t("关闭{tool}", { tool: t(title) })} onClick={() => choose(key, false)}
          title={t("本次必用{tool}，点击取消", { tool: t(title) })}
          className="flex items-center gap-1 rounded-full bg-blue-500/10 px-3 py-1 text-blue-600 dark:text-blue-300">
          <Icon className="size-4" />{t(title)}<XIcon className="size-3.5" />
        </button>
      })}
      {(mode.research || selected) && !mode.running && <span className="text-muted-foreground text-xs">
        {agents ? t("分工会额外消耗额度") : t("多轮执行会额外消耗额度")}
      </span>}
      {editing && current && <Suspense><ProjectDialog project={current} onClose={() => edit(false)} /></Suspense>}
    </div>
  )
}
