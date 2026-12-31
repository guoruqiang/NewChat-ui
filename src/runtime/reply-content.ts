import type { ThreadAssistantMessagePart } from "@assistant-ui/react"
import { previewNotice } from "@/lib/api/image-preview"
import { sourceLink } from "@/lib/api/search"
import { picturePart } from "@/lib/image-data"
import type { ChatDelta } from "@/lib/types"

/** 一轮开始前已累计的内容，随待取记录保存在本机。 */
export type SavedReply = { reasoning: string; text: string; extra: ThreadAssistantMessagePart[]; sources: ThreadAssistantMessagePart[] }

// 普通聊天的一条回答。在线生成和取回后回放共用，两边写进历史的内容一致。
export class ReplyContent {
  private readonly saved: SavedReply
  private readonly key?: string
  private searching = ""
  private drawing = false

  constructor(key?: string, before?: SavedReply) {
    this.key = key
    this.saved = before ? structuredClone(before) : { reasoning: "", text: "", extra: [], sources: [] }
  }

  add(delta: ChatDelta) {
    const { saved } = this
    saved.reasoning += delta.reasoning ?? ""
    saved.text += delta.text ?? ""
    this.searching = delta.searching ?? this.searching
    this.drawing = delta.drawing ?? this.drawing
    if (delta.source) {
      const source = sourceLink(delta.source.url, delta.source.title, this.key)
      if (source) saved.sources.push({ type: "source", sourceType: "url", id: source.url, ...source })
    }
    if (delta.previewUrl && !saved.extra.some(part => part.type === "data" && part.data === previewNotice)) this.note(previewNotice)
    if (delta.image) saved.extra.push(picturePart(delta.image, delta.imageMeta))
    if (delta.activity) this.note(delta.activity)
  }

  note(data: string) {
    this.saved.extra.push({ type: "data", name: "activity", data })
  }

  save(): SavedReply {
    return structuredClone(this.saved)
  }

  // 每次给出累计内容。收到正文前保留思考块的生成状态，不输出空的文字块。
  get parts(): ThreadAssistantMessagePart[] {
    const { reasoning, text, extra, sources } = this.saved
    return [
      ...(reasoning ? [{ type: "reasoning" as const, text: reasoning }] : []),
      ...(text ? [{ type: "text" as const, text }] : []),
      ...extra, ...sources,
      ...(this.drawing ? [{ type: "data" as const, name: "drawing", data: "" }] : []),
      ...(this.searching ? [{ type: "data" as const, name: "searching", data: this.searching }] : []),
    ]
  }
}
