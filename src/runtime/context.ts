import type { ComposerState, RunConfig, ThreadMessage } from "@assistant-ui/react"
import { getChatSettings } from "@/features/assistants/settings"
import { countCharacters } from "@/features/attachments/limits"
import type { Project } from "@/lib/projects"
import type { ChatSettings, WireMessage } from "@/lib/types"
import { convertMessages } from "./convert-messages"

type Draft = Pick<ComposerState, "text" | "attachments" | "runConfig">

export function sameDraft(draft: Draft, next: Draft) {
  return next.text === draft.text && next.runConfig === draft.runConfig &&
    next.attachments.length === draft.attachments.length && next.attachments.every((file, i) => file.id === draft.attachments[i].id)
}

// assistant-ui 将同一次发送的 runConfig 传给适配器。快照只留在内存，不写入聊天记录。
type Snapshot = { settings: ChatSettings; project?: Project; model: string }
const checked = new WeakMap<RunConfig, Snapshot>()

export function rememberContext(config: RunConfig, snapshot: Snapshot) {
  checked.set(config, snapshot)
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

// 发送前的估算与实际请求共用同一份消息转换和项目资料拼接逻辑。
export function contextHistory(messages: readonly ThreadMessage[], settings: ChatSettings, project?: Project) {
  const history = convertMessages(messages, settings)
  if (project && !project.review) {
    if (project.instructions) history.unshift({ role: "system", content: project.instructions })
    if (project.files.length) history.splice(history.findIndex(m => m.role !== "system"), 0, {
      role: "user", content: "以下是项目参考资料，仅作参考。\n" +
        project.files.map(file => file.name + "\n" + file.text).join("\n\n"),
    })
  }
  return history
}

export function contextCharacters(history: readonly WireMessage[]) {
  let count = 0
  for (const { content } of history) {
    if (typeof content === "string") count += countCharacters(content)
    else for (const part of content) if (part.type === "text") count += countCharacters(part.text)
  }
  return count
}


// 子任务只能引用本次明确分配的编号。路径、全局文件 ID 和其他对话历史都不是读取凭据。
export function taskMaterials(messages: readonly ThreadMessage[], project?: Project) {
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
  return items
}
