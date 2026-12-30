import { Suspense, useId, useLayoutEffect, useRef, useState } from "react"
import { lazyPart } from "@/lib/lazy"
import { getFileDataURL } from "@assistant-ui/core/internal"
import { GripVerticalIcon, MoreHorizontalIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { localLabel, useT } from "@/i18n"
import { cn } from "@/lib/utils"
import { getSession } from "@/lib/api/session"
import { serverDetail } from "@/lib/api/errors"
import { ApiError } from "@/lib/types"
import { useCurrentModel } from "@/lib/chat-options"
import { selectRange, type Revision } from "@/features/artifacts/selection"
import { compressImage } from "@/features/attachments/image"
import { expireSession } from "@/features/auth/auth-store"
import { blockLabels, emptyBlock } from "./blocks"
import { rewrite } from "./rewrite"
import { validPageImage, type Block } from "./store"

const Code = lazyPart(() => import("@/components/assistant-ui/elements/shiki-highlighter").then(m => ({ default: m.SyntaxHighlighter })))
const types = Object.keys(blockLabels) as Block["type"][]
type Selected = { id: string; text: string; range: Revision; replace(text: string): void }

export default function Editor({ blocks, update }: { blocks: Block[]; update(next: Block[]): void }) {
  const t = useT()
  const model = useCurrentModel()
  const [code, editCode] = useState<string>()
  const [menu, show] = useState<{ id: string; index: number }>()
  const [selected, select] = useState<Selected>()
  const [editing, edit] = useState(false)
  const [working, work] = useState(false)
  const [error, fail] = useState("")
  const listbox = useId()
  const pending = useRef<AbortController>(undefined)
  const composing = useRef(false)
  const current = useRef<Block[]>(null)
  useLayoutEffect(() => {
    current.current = blocks
    return () => { current.current = null }
  }, [blocks])

  useLayoutEffect(() => () => pending.current?.abort(), [])

  function write(next: Block[]) {
    select(undefined)
    update(next)
  }
  function move(from: number, to: number) {
    const copy = blocks.slice()
    copy.splice(to, 0, ...copy.splice(from, 1))
    write(copy)
  }
  async function insertImage(index: number, file: File) {
    fail("")
    try {
      const image = await getFileDataURL(await compressImage(file, new AbortController().signal))
      if (current.current !== blocks) return fail(t("页面已更改，请重新操作。"))
      if (!validPageImage(image)) return fail(t("图片压缩失败，请换一张图片。"))
      const block = blocks[index]
      const imageBlock: Block = { type: "image", id: crypto.randomUUID(), image, text: file.name }
      if (block.type === "image" || block.type === "paragraph" && !block.text) write(blocks.with(index, imageBlock))
      else write(blocks.toSpliced(index + 1, 0, imageBlock))
    } catch { fail(t("图片压缩失败，请换一张图片。")) }
  }
  async function submit(instruction: string) {
    if (!model || !selected || !instruction.trim() || working) return
    const session = getSession()!
    const controller = new AbortController()
    pending.current = controller
    work(true)
    fail("")
    try {
      const text = await rewrite({ session, model: model.id, chat: model.protocol === "chat" },
        selected.text, selected.range, instruction, controller.signal)
      if (controller.signal.aborted) return
      if (session !== getSession() || current.current !== blocks) return fail(t("页面已更改，请重新操作。"))
      selected.replace(text)
      edit(false)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) expireSession(session, undefined, error)
      fail(error instanceof ApiError ? serverDetail(error) || localLabel(error.message) : t("改写失败。"))
    } finally { if (pending.current === controller) work(false) }
  }

  return <div className="flex min-w-0 flex-col gap-4">
    {blocks.map((block, index) => {
      const { id, type } = block
      const label = t(blockLabels[type])
      const active = menu?.id === id
      const field = (text: string, replace: (value: string) => void, name = label) =>
        <textarea rows={1} aria-label={name}
          aria-haspopup={type === "paragraph" ? "listbox" : undefined}
          aria-controls={active ? listbox : undefined}
          aria-activedescendant={active ? listbox + menu.index : undefined}
          value={text.replace(/\r\n?/g, "\n")} ref={field => {
          if (!field || editing) return
          const changed = () => {
            const { selectionStart: start, selectionEnd: end } = field
            select(start < end ? { id, text, range: selectRange(text, start, end), replace } : undefined)
          }
          field.addEventListener("selectionchange", changed)
          return () => field.removeEventListener("selectionchange", changed)
        }}
          className={cn("field-sizing-content block min-h-9 w-full resize-y rounded-md bg-transparent px-2 py-1 leading-7 outline-none focus:bg-muted/40",
            type === "heading" && "text-xl font-semibold", type === "quote" && "border-s-2 ps-4",
            type === "list" && "border-s ps-4", type === "code" && "min-h-24 font-mono text-sm",
            type === "table" && "min-w-28 text-sm")}
          placeholder={type === "paragraph" ? t("输入 / 插入内容块") : type === "list" ? t("每行一项") : label}
          onCompositionStart={() => { composing.current = true; show(undefined) }}
          onCompositionEnd={() => { composing.current = false }}
          onChange={e => {
            const value = e.target.value
            show(type === "paragraph" && !text && value === "/" && !composing.current && !(e.nativeEvent as InputEvent).isComposing
              ? { id, index: 0 } : undefined)
            replace(value)
          }}
          onBlur={() => { composing.current = false; if (active) show(undefined) }}
          onKeyDown={e => {
            if (!active || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              show({ id, index: (menu.index + (e.key === "ArrowDown" ? 1 : -1) + types.length) % types.length })
            } else if (e.key === "Enter") { e.preventDefault(); choose(types[menu.index]) }
            else if (e.key === "Escape") show(undefined)
          }} />
      function change(next: Block) { write(blocks.with(index, next)) }
      function choose(kind: Block["type"]) {
        show(undefined)
        if (kind === "code") editCode(id)
        change({ ...emptyBlock(kind), id })
      }
      return <div key={id} className="group relative flex min-w-0 items-start gap-1" data-block={block.type}
        onDragOver={e => { if (e.dataTransfer.types.includes("text/page-block")) e.preventDefault() }}
        onDrop={e => {
          const from = blocks.findIndex(b => b.id === e.dataTransfer.getData("text/page-block"))
          if (from >= 0) { e.preventDefault(); move(from, index) }
        }}
        onPaste={e => {
          const file = e.clipboardData.files[0]
          if (file?.type.startsWith("image/")) { e.preventDefault(); void insertImage(index, file) }
        }}>
        <span draggable className="text-muted-foreground cursor-grab rounded-md py-2" title={t("拖动排序")}
          onDragStart={e => e.dataTransfer.setData("text/page-block", id)}><GripVerticalIcon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          {block.type === "table" ? <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse"><tbody>{block.rows.map((row, r) => <tr key={r}>
                {row.map((cell, c) => <td key={c} className="border align-top">
                  {field(cell, value => change({ ...block, rows: block.rows.with(r, row.with(c, value)) }),
                    t("第 {row} 行第 {col} 列", { row: r + 1, col: c + 1 }))}
                </td>)}
              </tr>)}</tbody></table>
            </div>
            <Button size="sm" variant="ghost" onClick={() => change({ ...block, rows: [...block.rows, block.rows[0].map(() => "")] })}>{t("添加行")}</Button>
            <Button size="sm" variant="ghost" onClick={() => change({ ...block, rows: block.rows.map(row => [...row, ""]) })}>{t("添加列")}</Button>
          </> : block.type === "image" ? <label className="focus-within:ring-ring grid cursor-pointer gap-2 rounded-xl border p-3 text-sm focus-within:ring-2">
            {block.image && <img alt={block.text} src={block.image} className="max-h-96 max-w-full object-contain" />}
            {t("粘贴或上传图片")}
            <input type="file" className="sr-only" accept="image/png,image/jpeg,image/webp" onChange={e => {
              const file = e.currentTarget.files?.[0]
              if (file) void insertImage(index, file)
              e.currentTarget.value = ""
            }} />
          </label> : block.type === "list" ? field(block.items.join("\n"), text => change({ ...block, items: text.split("\n") })) :
            block.type === "code" && code !== id ? <button type="button" className="block w-full text-start" aria-label={t("编辑代码")}
              onClick={() => editCode(id)}>
              <Suspense fallback={<pre>{block.text}</pre>}><Code code={block.text} language={block.language || "text"} /></Suspense>
            </button> : <>
              {block.type === "code" && <div className="flex items-center gap-2">
                <Input aria-label={t("代码语言")} placeholder={t("代码语言")} value={block.language}
                  onChange={e => change({ ...block, language: e.target.value.replace(/`/g, "") })} />
                <Button variant="ghost" onClick={() => editCode(undefined)}>{t("完成")}</Button>
              </div>}
              {field(block.text, text => change({ ...block, text }))}
            </>}
          {active && <div id={listbox} role="listbox" aria-label={t("内容块类型")}
            className="aui-composer-trigger-popover bg-popover text-popover-foreground absolute z-20 mt-1 max-h-[min(36dvh,18rem)] w-64 max-w-full overflow-y-auto overscroll-contain rounded-xl border py-1 shadow-sm">
            {types.map((kind, index) => <button key={kind} id={listbox + index} tabIndex={-1} role="option" aria-selected={menu.index === index}
              className="hover:bg-accent aria-selected:bg-accent flex w-full px-3 py-2 text-start text-sm font-medium"
              ref={node => { if (node && index === menu.index) node.scrollIntoView({ block: "nearest" }) }}
              onMouseDown={e => e.preventDefault()} onClick={() => choose(kind)}>{t(blockLabels[kind])}</button>)}
          </div>}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("内容块操作")} />}>
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!index} onClick={() => move(index, index - 1)}>{t("上移")}</DropdownMenuItem>
            <DropdownMenuItem disabled={index === blocks.length - 1} onClick={() => move(index, index + 1)}>{t("下移")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => write(blocks.toSpliced(index + 1, 0, emptyBlock()))}>{t("在下方插入")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => write(blocks.toSpliced(index, 1))}>{t("删除")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {selected?.id === id && !editing && <Button size="sm" className="absolute end-4 bottom-full z-10 rounded-full shadow-md"
          onMouseDown={e => e.preventDefault()} disabled={!model} onClick={() => { fail(""); edit(true) }}>{t("请模型改写")}</Button>}
      </div>
    })}
    <Button variant="ghost" className="text-muted-foreground self-start" onClick={() => write([...blocks, emptyBlock()])}>{t("添加内容块")}</Button>
    {error && !editing && <p role="alert" className="text-destructive text-sm">{error}</p>}
    {editing && selected && <Dialog open onOpenChange={value => {
      if (value) return
      pending.current?.abort()
      work(false)
      edit(false)
      select(undefined)
      fail("")
    }}>
      <DialogContent>
        <DialogTitle>{t("请模型改写")}</DialogTitle>
        <blockquote className="text-muted-foreground truncate border-s-2 ps-2">{selected.range.text}</blockquote>
        <form className="grid gap-3" onSubmit={event => {
          event.preventDefault()
          void submit(String(new FormData(event.currentTarget).get("instruction")))
        }}>
          <Input autoFocus required name="instruction" aria-label={t("需要怎样修改？")} placeholder={t("需要怎样修改？")} />
          <Button type="submit" disabled={working}>{t("发送修改要求")}</Button>
        </form>
        {error && <p className="text-destructive text-sm wrap-anywhere" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>}
  </div>
}
