import { createContext, useContext, type SyntheticEvent } from "react"
import { useAui, useAuiState, type ThreadMessage, type ThreadUserMessage } from "@assistant-ui/react"
import { userText } from "@/app/chat-errors"
import { defaultContextLimit } from "@/config/models"
import { isPartialRevision } from "@/features/artifacts/grant"
import type { Folder } from "@/features/workspace-folder/folder"
import type { Memory } from "@/lib/memories"
import { getSession } from "@/lib/api/session"
import { featureEnabled, getImageModel, getImageOptions, modelEffort, requiredTools, runMode, taskMode, toolOptions, useImageMode, useCurrentModel, useEffort, useFeature, useMemories, useTaskMode } from "@/lib/chat-options"
import { modelCatalog } from "@/lib/model-catalog"
import { readProjects, useProjects, type Project } from "@/lib/projects"
import { compactPlan, compactReader, contextCharacters, contextEstimate, contextHistory, contextSettings, draftMessage, latestCompact, queuedQuestions, rememberContext, sameDraft } from "@/runtime/context"
import type { TaskState } from "@/runtime/tasks/state"

export type ContextNotice = { count: number; limit: number; send(): void }
  | { error: "无法读取本机记忆" | "无法读取项目资料"; send?: never }
export const ConfirmContext = createContext<(notice: ContextNotice) => void>(() => {})

export function useContextMemories() {
  const { temporary } = useEffort()
  const [memory] = useFeature("memory")
  const locked = useAuiState(s => s.threads.threadItems.find(i => i.id === s.threads.mainThreadId)?.custom?.locked)
  return useMemories(memory && !temporary && !locked ? getSession()?.accountId : undefined).list
}

/** 当前模型能否使用官方压缩。 */
export function useCompactReader() {
  return compactReader(getSession(), useCurrentModel())
}

export function useContextUsage(instructions?: string) {
  const messages = useAuiState(s => s.thread.messages)
  const draft = useAuiState(s => s.composer)
  const { current } = useProjects()
  const { selected, research } = useTaskMode()
  const image = useImageMode()
  const list = useContextMemories()
  const limit = useCurrentModel()?.contextLimit ?? defaultContextLimit
  const compact = latestCompact(messages, useCompactReader())
  const history = contextHistory([...messages, ...queuedQuestions(draft.queue), draftMessage(draft)], contextSettings(false), current, research || image.active ? "work" : selected, list, compact)
  return { used: contextCharacters(history, instructions), limit }
}

/** 手动压缩当前对话。没有可压缩的内容或正在生成时不能开始。 */
export function useCompact() {
  const aui = useAui()
  const { selected, research } = useTaskMode()
  const image = useImageMode()
  const from = research || image.active ? "work" : selected
  const reader = useCompactReader()
  function ready() {
    const { messages, isRunning, isDisabled } = aui.thread.getState()
    return !!reader && !isRunning && !isDisabled && !!compactPlan(messages, from, latestCompact(messages, reader))
  }
  function start() {
    const parentId = aui.thread.getState().messages.at(-1)?.id
    if (parentId && ready()) aui.thread.startRun({ parentId, runConfig: { custom: { mode: "compact", from } } })
  }
  return { ready, start }
}

// 在 assistant-ui 清空输入框、追加消息或切换分支之前检查。取消时无需回滚历史或附件。
export function useContextCheck(action: "send" | "queue" | "edit" | "reload" | "retry" | "recent" | "compact") {
  const aui = useAui()
  const notify = useContext(ConfirmContext)
  const { effort, temporary } = useEffort()
  return async (event: SyntheticEvent, { folder, review, output, signal, onSent }: {
    folder?: Folder; review?: ThreadUserMessage; output?: { message: ThreadUserMessage; file?: boolean }; signal?: AbortSignal; onSent?(): void
  } = {}) => {
    event.preventDefault()
    const session = getSession()
    const model = aui.modelContext.getState().modelName
    const { messages, isRunning, isDisabled, capabilities } = aui.thread.getState()
    const queue = action === "queue"
    if (!session || !model || isDisabled || (queue ? !isRunning || !capabilities.queue : isRunning)) return
    const threadId = aui.threads.getState().mainThreadId
    const { projectId, mode, locked, image: threadImage } = aui.threads.item("main").getState().custom ?? {}
    const info = modelCatalog(session).snapshot().models.find(m => m.id === model)
    const composer = action === "edit" ? aui.composer : aui.thread.composer()
    const draft = composer.getState()
    const last = messages.at(-1)
    // 独立提交运行结果，保留输入框中的草稿、附件和单次工具选择。
    const direct = output?.message ?? review
    const draftResearch = !output && (action === "send" || queue) && draft.runConfig.custom?.preset === "research"
    const restored = !direct && !folder && last?.role === "assistant" && last.id === draft.runConfig.custom?.restoredMessage &&
      !!draft.text && !draft.attachments.length && !draft.quote && draft.text === userText(messages)
    const target = queue ? undefined : action !== "send" ? aui.message.getState() : restored && capabilities.reload ? last : undefined
    if (target && isPartialRevision(messages, target.index)) return
    const reload = target?.role === "assistant" ? target : undefined
    if (reload?.metadata.custom.mode === "compact") {
      const { mode, from } = reload.metadata.custom
      return aui.thread.message({ id: reload.id }).reload({ runConfig: { custom: { mode, from } } })
    }
    if (!direct && !(reload ? capabilities.reload : draft.canSend)) return
    // 输入框原样发送只借用原问题和附件，按当前可见的选择运行。
    const previous = action === "send" ? undefined : reload ?? (target && messages[target.index + 1])
    const original = previous?.role === "assistant" && previous.metadata.custom.mode !== "compact" ? previous.metadata.custom : undefined
    const level = modelEffort(info, typeof original?.effort === "string" ? original.effort : effort)
    const code = (action === "send" || queue) && (output ? output.file && info?.tools !== false : draft.runConfig.custom?.code === true) && taskMode("code")
    const requested = code || (original?.mode
      ? taskMode(original.mode)
      : runMode(mode, level?.id ?? "", info))
    // 备份导入只保留只读展示数据。仅本站该轮助手元数据可恢复研究，不从任务正文推断授权。
    const preset = requested === "code" || direct ? undefined
      : original ? (original.preset === "research" || original.preset === "image" ? original.preset : undefined)
      : draftResearch ? "research"
      : threadImage && taskMode("work") && info?.tools !== false && toolOptions(info).image_generation ? "image" : undefined
    const image = preset === "image" ? {
      imageOptions: original ? original.imageOptions : getImageOptions(),
      imageTarget: original ? original.imageTarget : draft.runConfig.custom?.imageTarget,
      imageModel: original?.imageModel ?? getImageModel(),
    } : {}
    const selected = preset ? taskMode("work") : requested
    if ((review || folder) && selected !== "code") return

    // 读取项目和等待确认期间，用户可能已经切换会话、修改输入或重新选择模型。
    function current() {
      if (signal?.aborted || getSession() !== session || aui.threads.getState().mainThreadId !== threadId ||
          aui.modelContext.getState().modelName !== model ||
          aui.threads.item("main").getState().custom?.locked !== locked ||
          aui.threads.item("main").getState().custom?.mode !== mode ||
          aui.threads.item("main").getState().custom?.image !== threadImage ||
          aui.threads.item("main").getState().custom?.projectId !== projectId) return false
      const thread = aui.thread.getState()
      if (thread.isRunning !== queue || thread.isDisabled || thread.messages.at(-1)?.id !== last?.id) return false
      if (queue && !thread.messages.at(-1)?.content.some(part =>
        part.type === "data" && part.name === "task" && !(part.data as TaskState).ended)) return false
      const next = composer.getState()
      return (direct || reload || next.canSend) && sameDraft(draft, next)
    }
    let project: Project | undefined
    let memories: Memory[] = []
    if (!temporary && !locked && projectId) {
      try {
        project = (await readProjects(session.accountId)).find(p => p.id === projectId)
      } catch {
        if (current()) notify({ error: "无法读取项目资料" })
        return
      }
      if (!current()) return
    }
    if (!temporary && !locked && featureEnabled("memory")) {
      try {
        memories = await (await import("@/lib/memories")).readMemories(session.accountId)
      } catch {
        if (current()) notify({ error: "无法读取本机记忆" })
        return
      }
      if (!current()) return
    }
    const history: ThreadMessage[] = messages.slice(0, target?.index)
    const question = direct ?? draftMessage(draft)
    if (queue) history.push(...queuedQuestions(draft.queue))
    if (!reload) history.push(question)
    const recentOnly = action === "recent"
    const settings = contextSettings(recentOnly)
    const limit = info?.contextLimit ?? defaultContextLimit
    // 压缩较早的对话后能放下就直接发送，由运行时先压缩。
    const reader = compactReader(session, info)
    const { count, rest } = contextEstimate(history, limit, settings, project, selected, memories,
      { compact: latestCompact(history, reader, original?.compact), instructions: folder?.instructions, reader: recentOnly ? undefined : reader })

    const send = (keepAll = recentOnly) => {
      if (!current()) return
      // 编辑器会继承主输入框的配置。编辑、重试和重新生成都不能拿走新草稿的必用工具。
      const source = action === "send" ? draft.runConfig.custom : reload?.metadata.custom
      const custom = direct ? {} : reload || action === "edit"
        ? { recentOnly, requiredTools: requiredTools(source) } : draft.runConfig.custom
      const runConfig = { custom: { ...custom, ...image, preset, mode: selected, effort: level?.id,
        compact: action === "compact" || original?.compact, keepAll } }
      rememberContext(runConfig, { settings, project, model, folder, queued: queue ? { question, limit } : undefined })
      if (direct) {
        const { content, metadata, attachments } = direct
        aui.thread.append({ role: "user", content, metadata, attachments, runConfig })
        onSent?.()
      } else if (reload) {
        if (restored && reload.id === last?.id && action !== "reload") composer.setText("")
        // 原样发送走 reload，无法触发普通发送时清空必用工具的 composer.send 事件。
        if (action === "send") {
          const { requiredTools: _tools, tool: _tool, restoredMessage: _restored, preset: _preset, code: _code, imageTarget: _target, imageOptions: _options, imageModel: _model, ...custom } = draft.runConfig.custom ?? {}
          composer.setRunConfig({ custom })
        }
        aui.thread.message({ id: reload.id }).reload({ runConfig })
      } else {
        composer.setRunConfig(runConfig)
        if (queue) composer.send({ steer: false })
        else composer.send()
      }
    }
    if (action === "compact" || rest <= limit) send()
    else notify({
      count, limit,
      send: () => send(true),
    })
  }
}
