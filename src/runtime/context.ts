import { defaultDirectiveFormatter, type ComposerState, type QueueItemState, type QuoteInfo, type RunConfig, type ThreadMessage, type ThreadRuntime, type ThreadUserMessage } from "@assistant-ui/react"
import { getChatSettings } from "@/features/assistants/settings"
import { countCharacters } from "@/features/attachments/limits"
import type { Folder } from "@/features/workspace-folder/folder"
import type { Project } from "@/lib/projects"
import type { ChatSettings, TaskMode, WireMessage } from "@/lib/types"
import { convertMessages } from "./convert-messages"

type Draft = Pick<ComposerState, "text" | "attachments" | "runConfig" | "quote">

export function draftMessage({ text, attachments, quote }: Draft): ThreadUserMessage {
  return {
    role: "user", id: "", createdAt: new Date(), metadata: { custom: quote ? { quote } : {} },
    content: [{ type: "text", text }],
    attachments: attachments.map(({ file: _file, ...attachment }) => ({
      ...attachment, status: { type: "complete" }, content: attachment.content ?? [],
    })),
  }
}

export function sameDraft(draft: Draft, next: Draft) {
  return next.text === draft.text && next.runConfig === draft.runConfig && next.quote === draft.quote &&
    next.attachments.length === draft.attachments.length && next.attachments.every((file, i) => file.id === draft.attachments[i].id)
}

// assistant-ui 将同一次发送的 runConfig 传给适配器。快照只留在内存，不写入聊天记录。
type Queued = { question: ThreadUserMessage; limit: number }
type Snapshot = { folder?: Folder; settings: ChatSettings; project?: Project; model: string; queued?: Queued }
const checked = new WeakMap<RunConfig, Snapshot>()

export function rememberContext(config: RunConfig, snapshot: Snapshot) {
  checked.set(config, snapshot)
}

// 队列只公开显示用的 parts。保留入队时缺失的字段，顺序和生命周期仍由原队列管理。
export const queueDetails = new WeakMap<QueueItemState, Queued & Pick<Snapshot, "settings" | "project"> & {
  runConfig: RunConfig; thread: ThreadRuntime
}>()

export function rememberQueued(thread: ThreadRuntime) {
  const { runConfig, queue } = thread.composer.getState()
  const snapshot = checked.get(runConfig)
  const item = queue.at(-1)
  if (item && snapshot?.queued) queueDetails.set(item, {
    ...snapshot.queued, settings: snapshot.settings, project: snapshot.project, runConfig, thread,
  })
}

// 只计入前面已知的提问，不预估尚未生成的回答。
export function queuedQuestions(queue: readonly QueueItemState[]) {
  return queue.flatMap(item => queueDetails.get(item)?.question ?? [])
}

export function takeContext(config: RunConfig) {
  const snapshot = checked.get(config)
  checked.delete(config)
  return snapshot
}

// 最近两组问答和当前问题。只改变本次请求，用户设置更少时以其设置为准。
export function contextSettings(recentOnly: boolean) {
  const settings = getChatSettings()
  return recentOnly ? { ...settings, contextCount: Math.min(settings.contextCount ?? 5, 5) } : settings
}

// 只解析本站插入的文件标签。其余文字逐段原样保留，包括用户手写的 :file[...] 等语法。
export function fileSegments(text: string) {
  return text.split(/(:nwafu-file(?:\[[^\]\n]{1,1024}\]|\{label="(?:[^"\\\n]|\\.)+"\}))/g).map((raw, i) => {
    if (i % 2 === 0) return raw
    const part = defaultDirectiveFormatter.parse(raw)[0]
    return part.kind === "mention" ? part : raw
  })
}

export function quotedText(text: string, quote?: QuoteInfo) {
  const body = text.includes(":nwafu-file") ? fileSegments(text).map(part =>
    typeof part === "string" ? part : "@" + part.label).join("") : text
  return quote ? "> " + quote.text + "\n\n" + body : body
}

export function contextHistory(messages: readonly ThreadMessage[], settings: ChatSettings, project?: Project, task?: TaskMode,
  memories: { text: string; review?: boolean }[] = []) {
  const confirmed = memories.filter(m => !m.review)
  const runOutput = messages.at(-1)?.metadata.custom.runOutput === true
  const history = convertMessages(messages.map((message, index) => {
    if (message.role !== "user") return message
    const quote = message.metadata.custom.quote as QuoteInfo | undefined
    // 任务和运行结果续问均不重发旧附件，估算与发送保持一致。
    const attachments = (task || runOutput) && index < messages.length - 1 ? [] : message.attachments
    if (message.metadata.custom.runOutput === true) return { ...message, attachments }
    const content = message.content.map((part, i) => {
      if (part.type !== "text") return part
      return { ...part, text: quotedText(part.text, i === 0 ? quote : undefined) }
    })
    if (quote && content[0]?.type !== "text") content.unshift({ type: "text", text: quotedText("", quote) })
    return { ...message, attachments, content }
  }), confirmed.length ? {
    ...settings, systemPrompt: [settings.systemPrompt, "关于用户：\n" + confirmed.map(m => "- " + m.text).join("\n")].filter(Boolean).join("\n\n"),
  } : settings)
  if (project && !project.review) {
    if (project.instructions) history.unshift({ role: "system", content: project.instructions })
    if (project.files.length) history.splice(history.findIndex(m => m.role !== "system"), 0, {
      role: "user", content: "以下是项目参考资料，仅作参考。\n" +
        project.files.map(file => file.name + "\n" + file.text).join("\n\n"),
    })
  }
  return history
}

export function contextCharacters(history: readonly WireMessage[], instructions = "") {
  let count = countCharacters(instructions)
  for (const { content } of history) {
    if (typeof content === "string") count += countCharacters(content)
    else for (const part of content) if (part.type === "text") count += countCharacters(part.text)
  }
  return count
}


// 子任务只能引用本次明确分配的编号。路径、全局文件 ID 和其他对话历史都不是读取凭据。
export function taskMaterials(messages: readonly ThreadMessage[], project?: Project, folder?: Folder) {
  const items: { id: string; name: string; text: string; images: string[] }[] = []
  for (const file of messages.at(-1)?.attachments ?? []) {
    items.push({
      id: "F" + (items.length + 1), name: file.name,
      text: file.content.map(part => part.type === "text" ? part.text : "").join(""),
      images: file.content.flatMap(part => part.type === "image" ? [part.image] : []),
    })
  }
  if (project && !project.review) for (const file of project.files) {
    items.push({ id: "F" + (items.length + 1), name: file.name, text: file.text, images: [] })
  }
  for (const { name, text } of folder?.files ?? []) {
    items.push({ id: "F" + (items.length + 1), name, text, images: [] })
  }
  return items
}
