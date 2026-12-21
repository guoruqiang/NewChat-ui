import { useAui, useAuiState } from "@assistant-ui/react"
import { SearchIcon } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { useBeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { createIndex, readBatch } from "@/features/search"
import { setLanguage, useLanguage, useT } from "@/i18n"
import { siteFeature } from "@/lib/chat-options"
import { getSession } from "@/lib/api/session"
import { redactCredentials } from "@/runtime/tasks/redact"
import { messageChanges } from "@/lib/storage"
import { cn } from "@/lib/utils"
import { categories, useSettings, type SettingsCategory } from "./settings-context"
import { setTheme } from "./theme"

type Props = {
  account: string; initial: "" | ">" | null; close(): void; temporary?(): void; openPanel?(): void; library(): void
}
type Row = { label: string; snippet?: string; run(): void | Promise<boolean> }

export default function CommandPalette(props: Props) {
  const { account, initial } = props
  const [index] = useState(createIndex)
  const items = useAuiState(s => s.threads.threadItems)
  const [version, refresh] = useState(0)
  const [status, setStatus] = useState<"正在建立索引" | "无法读取本机对话。">()
  const [started, start] = useState(initial === "")
  useEffect(() => {
    const invalidate = (event: Event) => {
      index.remove((event as CustomEvent<string>).detail)
      refresh(v => v + 1)
    }
    messageChanges.addEventListener(account, invalidate)
    return () => messageChanges.removeEventListener(account, invalidate)
  }, [account, index])
  useEffect(() => {
    if (!started) return
    let active = true
    const key = getSession()?.apiKey
    const titles = new Map(items.flatMap(item => item.remoteId && !item.custom?.locked
      ? [[item.remoteId, redactCredentials(item.title ?? "", key)] as const] : []))
    for (const id of index.entries.keys()) if (!titles.has(id)) index.remove(id)
    const ids = [...titles.keys()].filter(id => !index.entries.has(id) || titles.get(id) !== index.entries.get(id)?.title)
    async function build() {
      if (ids.length) setStatus("正在建立索引")
      for (let i = 0; i < ids.length; i += 16) {
        const batch = ids.slice(i, i + 16)
        const records = await readBatch(account, batch)
        if (!active) return
        batch.forEach((id, n) => index.put(id, titles.get(id)!, records[n]))
      }
      if (active) setStatus(undefined)
    }
    void build().catch(() => { if (active) setStatus("无法读取本机对话。") })
    return () => { active = false }
  }, [items, index, started, account, version])
  if (initial === null) return null
  return <Picker key={initial} {...props} initial={initial} index={index} status={status} start={() => start(true)} />
}

function Picker({ initial, close, temporary, openPanel, library, index, status, start }: Props & {
  initial: string; index: ReturnType<typeof createIndex>; status?: string; start(): void
}) {
  const t = useT()
  const aui = useAui()
  const begin = useBeginThreadSwitch()
  const settings = useSettings()
  const language = useLanguage()
  const input = useRef<HTMLInputElement>(null)
  const focus = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const [query, change] = useState<string>(initial)
  const [position, move] = useState(0)
  const [error, fail] = useState(false)
  const command = query.startsWith(">")
  const items = useAuiState(s => s.threads.threadItems)
  const id = useAuiState(s => s.threads.mainThreadId)
  const current = items.find(item => item.id === id)
  useEffect(() => { if (!command) start() }, [command, start])
  const commands: Row[] = [
    { label: t("新对话"), run() {
      begin(aui.threads.getState().newThreadId, null)
      aui.threads.switchToNewThread()
    } },
    ...(temporary ? [{ label: t("临时聊天"), run: temporary }] : []),
    ...(Object.keys(categories) as SettingsCategory[]).filter(name => name !== "schedule" || siteFeature("schedule")).map(category => ({
      label: t("设置 · {name}", { name: t(categories[category]) }),
      run: () => settings?.open({ category, finalFocus: focus }),
    })),
    { label: t("切换主题"), run: () => setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark") },
    { label: t("切换语言"), run: () => setLanguage(language === "en" ? "zh-CN" : "en") },
    ...(openPanel ? [{ label: t("打开右侧栏"), run: openPanel }] : []),
    { label: t("打开资料库"), run: library },
    ...(current?.status === "regular" ? [{ label: t("归档当前对话"), run: () => aui.threads.item({ id }).archive() }] : []),
  ]
  const needle = (command ? query.slice(1) : query).trim().toLowerCase()
  const available = new Map(items.filter(item => !item.custom?.locked).map(item => [item.remoteId, item.id]))
  const rows: Row[] = command ? commands.filter(c => c.label.toLowerCase().includes(needle))
    : index.search(needle).flatMap(result => {
      const target = available.get(result.id)
      return target ? [{ label: result.title || t("未命名对话"), snippet: result.snippet, run() {
        begin(target)
        aui.threads.switchToThread(target, { unarchive: false })
      } }] : []
    })
  const active = position < rows.length ? position : 0
  const option = listId + "-" + active
  useEffect(() => { document.getElementById(option)?.scrollIntoView({ block: "nearest" }) }, [option])
  async function select(row: Row) {
    if (await row.run() === false) fail(true)
    else close()
  }
  function highlight(text: string) {
    const i = needle ? text.toLowerCase().indexOf(needle) : -1
    return i < 0 ? text : <>{text.slice(0, i)}<mark className="text-foreground/95 rounded bg-amber-400/35 px-0.5">
      {text.slice(i, i + needle.length)}</mark>{text.slice(i + needle.length)}</>
  }
  const label = t(command ? "命令面板" : "搜索对话内容")
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent data-palette showCloseButton={false} initialFocus={input}
      className="flex max-w-sm flex-col gap-0 overflow-hidden rounded-[20px] p-0">
      <DialogTitle className="sr-only">{label}</DialogTitle>
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <SearchIcon className="text-muted-foreground size-3.5 shrink-0" />
        <input ref={input} role="combobox" aria-label={label} aria-controls={listId} aria-autocomplete="list"
          aria-expanded={rows.length > 0} aria-activedescendant={rows.length ? option : undefined}
          placeholder={t(command ? "搜索命令" : "输入 > 查看命令")} value={query}
          className="text-foreground/85 placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
          onChange={e => { change(e.target.value); move(0) }} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !rows.length) return
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              move((active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length)
            } else if (event.key === "Enter") {
              event.preventDefault()
              select(rows[active])
            }
          }} />
        <button aria-label={t("关闭")} className="text-muted-foreground rounded px-1.5 py-0.5 text-xs" onClick={close}>esc</button>
      </div>
      {error && <p role="alert">{t("无法加载英文，请稍后重试。")}</p>}
      {!command && status && <p role="status" className="text-muted-foreground px-3 pb-2 text-xs">
        {t(status === "正在建立索引" ? "正在建立索引" : "无法读取本机对话。")}
      </p>}
      <div id={listId} role="listbox" aria-label={label}
        className="border-foreground/[0.07] flex max-h-72 flex-col overflow-y-auto border-t p-1.5">
        {rows.map((row, n) => <button key={n} id={listId + "-" + n} role="option" tabIndex={-1} aria-selected={active === n}
          className={cn("flex shrink-0 flex-col gap-1 rounded-xl px-2 py-1.5 text-start transition-colors",
            n === active ? "bg-foreground/[0.06]" : "hover:bg-foreground/[0.03]")} onClick={() => select(row)}>
          <span className="w-full truncate text-[13px]">{highlight(row.label)}</span>
          {row.snippet && <span className="text-muted-foreground w-full truncate text-xs">{highlight(row.snippet)}</span>}
        </button>)}
        {!rows.length && (command || !status) && <p role="status" className="text-muted-foreground px-2 py-4 text-center text-xs">
          {t(command ? "没有匹配的命令" : "没有找到相关对话")}
        </p>}
      </div>
    </DialogContent>
  </Dialog>
}
