import { useAui, useAuiState } from "@assistant-ui/react"
import { useState } from "react"
import { ImageIcon, XIcon } from "lucide-react"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useT } from "@/i18n"
import { branchImage } from "@/lib/api/images"
import { useImageOptions } from "@/lib/chat-options"
import { imageChoices } from "@/lib/image-options"

const labels = { format: "格式", ratio: "比例", resolution: "清晰度", quality: "质量", count: "张数" } as const
const quality = { low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高" } as const

function FrameDuration({ value, change }: { value: number; change(value: number): void }) {
  const t = useT()
  const [draft, setDraft] = useState(String(value))
  function apply() {
    const next = draft ? Math.max(20, Math.min(2000, Math.round(Number(draft) / 10) * 10)) : value
    setDraft(String(next))
    change(next)
  }
  return <label className="flex items-center justify-between gap-2">
    {t("每帧时长（毫秒）")}
    <input type="number" min="20" max="2000" step="10" value={draft} onBlur={apply}
      onChange={event => {
        const { value, valueAsNumber, validity } = event.currentTarget
        setDraft(value)
        if (value && validity.valid) change(valueAsNumber)
      }}
      onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur() }}
      className="border-input h-8 w-32 rounded-lg border px-2.5 text-sm" />
  </label>
}

function Target({ id }: { id: string }) {
  const aui = useAui()
  const t = useT()
  const image = useAuiState(s => branchImage(s.thread.messages, id))
  return <div className="bg-muted relative flex items-center gap-1 rounded-xl">
    {image ? <img className="size-12 rounded-xl object-cover" src={image} alt={t("待修改的图片")} />
      : <span className="p-2 pr-6 text-xs">{t("原图已不在当前对话分支，请重新选择。")}</span>}
    <button type="button" className="bg-background absolute -top-1 -right-1 rounded-full p-1 shadow"
      aria-label={t("移除参考图")} onClick={() => {
        const { imageTarget: _target, ...custom } = aui.composer.getState().runConfig.custom ?? {}
        aui.composer.setRunConfig({ custom })
      }}><XIcon className="size-3" /></button>
  </div>
}

export default function ImageOptions({ close }: { close(): void }) {
  const t = useT()
  const { selected, model, change, clear } = useImageOptions()
  const target = useAuiState(s => s.composer.runConfig.custom?.imageTarget)
  const choices = imageChoices(model)
  const fields = (Object.keys(labels) as (keyof typeof labels)[]).filter(field => choices[field].length)
  function title(field: keyof typeof labels, value: string | number) {
    if (field === "quality") return t(quality[value as keyof typeof quality])
    if (field === "format") return value === "webp" ? "WebP" : String(value).toUpperCase()
    return field === "count" ? "× " + value : String(value)
  }
  const summary = fields.flatMap(field => selected[field] ? [title(field, selected[field])] : [])
  return <>
    {typeof target === "string" && <Target id={target} />}
    <div className="flex max-w-full min-w-0 items-center gap-1 rounded-full bg-blue-500/10 px-3 py-1 text-blue-600 dark:text-blue-300">
      <Popover>
        <PopoverTrigger aria-label={t("图像设置")} className="flex min-w-0 items-center gap-1">
          <ImageIcon className="size-4 shrink-0" />
          <span className="truncate">{[t("创建图像"), ...summary].join(" · ")}</span>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="max-h-[min(80dvh,var(--available-height))] max-w-[90vw] overflow-y-auto rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <PopoverTitle>{t("图像设置")}</PopoverTitle>
            <button type="button" onClick={clear} className="text-muted-foreground text-xs hover:underline">{t("恢复自动")}</button>
          </div>
          {fields.map(field => {
            const items = [{ value: "auto", label: t("自动") }, ...choices[field].map(value => ({ value: String(value), label: title(field, value) }))]
            return <div key={field} className="flex items-center justify-between gap-2">
              <span>{t(labels[field])}</span>
              <Select items={items} value={String(selected[field] ?? "auto")} onValueChange={value =>
                change(field, choices[field].find(item => String(item) === value))}>
                <SelectTrigger className="w-32" aria-label={t(labels[field])}><SelectValue /></SelectTrigger>
                <SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          })}
          {selected.format === "gif" && <>
            <div className="flex items-center justify-between gap-2">
              <span>{t("帧数")}</span>
              <Select value={String(selected.frameCount)} onValueChange={value => value && change("frameCount", Number(value))}>
                <SelectTrigger className="w-32" aria-label={t("帧数")}><SelectValue /></SelectTrigger>
                <SelectContent>{Array.from({ length: 15 }, (_, i) =>
                  <SelectItem key={i} value={String(i + 2)}>{i + 2}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <FrameDuration value={selected.frameDuration!} change={value => change("frameDuration", value)} />
          </>}
          <p className="text-muted-foreground text-xs">{t("张数只用于生成新图。")}</p>
        </PopoverContent>
      </Popover>
      <button type="button" aria-label={t("关闭{tool}", { tool: t("创建图像") })} onClick={close}>
        <XIcon className="size-3.5" />
      </button>
    </div>
  </>
}
