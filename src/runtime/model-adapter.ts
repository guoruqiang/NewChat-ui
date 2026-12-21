import { report } from "@/features/attention/store"
import { VisionRequiredError } from "@/lib/types"
import type { ChatModelAdapter, ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import { modelParameters } from "@/config/models"
import { getSession } from "@/lib/api/session"
import { modelCatalog } from "@/lib/model-catalog"
import { getImageModel, requiredTools, searchMode, taskMode, toolOptions } from "@/lib/chat-options"
import { readProjects } from "@/lib/projects"
import { supportsImages } from "@/features/attachments/models"
import type { DocumentMeta } from "@/features/attachments/limits"
import { apiClient } from "@/lib/api/client"
import { isAbortError } from "@/lib/api/errors"
import { ApiError, type ChatRequest } from "@/lib/types"
import { previewNotice, rememberPreview } from "@/lib/api/image-preview"
import { contextHistory, contextSettings, takeContext } from "./context"

// 只取最近两个用户回合的可见文字，尊重上下文限制，不带系统提示、项目资料和附件。
function recentText(messages: readonly ThreadMessage[], count = messages.length) {
  const input: { role: "user" | "assistant"; text: string }[] = []
  let users = 0
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - count) && users < 2; i--) {
    const message = messages[i]
    if (message.role === "system") continue
    const text = message.content.filter(part => part.type === "text").map(part => part.text).join("\n")
    if (!text) continue
    if (message.role === "user") users++
    input.unshift({ role: message.role, text: message.role === "assistant" ? text.slice(-2000) : text })
  }
  return input
}

// 只遍历当前对话分支。按出现顺序编号，切换上下文条数时不会把同一个编号指向另一张图。
function editableImages(messages: readonly ThreadMessage[]) {
  const images: NonNullable<ChatRequest["editableImages"]>[number][] = []
  for (const message of messages) {
    if (message.role === "system") continue
    const attachments = message.attachments?.flatMap(file => {
      const { info } = file as DocumentMeta
      if (info?.scanned || info?.scanPages || file.contentType === "application/pdf" || /\.pdf$/i.test(file.name)) return []
      return file.content
    }) ?? []
    for (const part of [...message.content, ...attachments]) {
      if (part.type === "image" && /^data:image\/(png|jpeg|webp);base64,/.test(part.image)) {
        images.push({ role: message.role, image: part.image })
      }
    }
  }
  return images
}

export function createModelAdapter(projectId?: () => unknown, getThreadId?: () => string): ChatModelAdapter {
  const run: ChatModelAdapter["run"] = async function* ({
    messages, abortSignal, context, runConfig, unstable_threadId, unstable_assistantMessageId,
  }) {
    const model = context.config?.modelName
    const recovery = runConfig.custom?.resumeTask === true
      ? (await import("./tasks/recovery")).takeRecovery(runConfig) : undefined
    const mode = searchMode(model)
    const builtinSearch = mode.read() === "builtin"
    const snapshot = takeContext(runConfig)
    const settings = snapshot?.settings ?? contextSettings(runConfig.custom?.recentOnly === true)
    const session = getSession()
    const threadId = projectId && session && (unstable_threadId || getThreadId?.())
    if (threadId) report(session.accountId, threadId, "running")
    const selected = session && modelCatalog(session).snapshot().models.find(m => m.id === model)
    const enabled = toolOptions(selected ?? undefined)
    const { reasoningEfforts, sendTemperature } = modelParameters(selected ?? undefined)
    const effort = typeof runConfig.custom?.effort === "string" ? runConfig.custom.effort : context.config?.reasoningEffort
    const required = requiredTools(runConfig.custom)
    try {
      if (!model) throw new ApiError("model", "请先选择可用模型。")
      if (snapshot && snapshot.model !== model) throw new ApiError("model", "模型已切换，请确认后重试。")
      if (required.some(tool => !enabled[tool])) throw new ApiError("server", "当前模型未启用该工具，请切换模型或关闭工具。")
      const id = projectId?.()
      const project = snapshot ? snapshot.project :
        id && session ? (await readProjects(session.accountId)).find(p => p.id === id) : undefined
      if (session !== getSession() || abortSignal.aborted) return
      const selectedMode = runConfig.custom?.mode ? taskMode(runConfig.custom.mode) : undefined
      // 任务授权只涵盖本轮选择的附件。保留旧对话文字，不再次传送其他回合的附件内容。
      const allowed = selectedMode ? messages.map((m, i) =>
        i === messages.length - 1 || m.role !== "user" ? m : { ...m, attachments: [] }) : messages
      const history = contextHistory(allowed, settings, project)
      if (!supportsImages(model) && history.some(({ content }) => Array.isArray(content))) {
        throw new VisionRequiredError()
      }
      const request: ChatRequest = {
        model,
        protocol: enabled.protocol,
        enabledTools: enabled.enabledTools,
        imageModel: getImageModel(),
        builtinSearch,
        onSearchMode: mode.setValue,
        editableImages: enabled.image_generation ? editableImages(selectedMode ? messages.slice(-1) : messages) : undefined,
        requiredTools: required,
        searchId: unstable_threadId || messages[0]?.id,
        searchInput: enabled.web_search ? recentText(messages, settings.contextCount) : undefined,
        effort: enabled.reasoning && effort && reasoningEfforts.includes(effort) ? effort : undefined,
        signal: abortSignal,
        messages: history,
        temperature: sendTemperature ? settings.temperature : undefined,
      }
      if (runConfig.custom?.resumeTask === true && (!recovery || !selectedMode || !session)) throw new ApiError("server", "无法读取已保存的任务。")
      if (selectedMode && session) {
        if (selected?.tools === false) throw new ApiError("server", "当前模型不支持任务工具，请切换模型或返回聊天。")
        const { runTask, takeRevision } = await import("./tasks/engine")
        yield* runTask({
          mode: selectedMode, target: takeRevision(runConfig), request, session, project, messages, temporary: !projectId, persistent: !!getThreadId, recovery,
          threadId: unstable_threadId || getThreadId?.() || messages[0]?.id || crypto.randomUUID(),
          messageId: unstable_assistantMessageId || crypto.randomUUID(),
        })
        return
      }
      const stream = apiClient.streamChat(request)
      let text = ""
      let reasoning = ""
      let searching = ""
      let drawing = false
      let preview = false
      const extra: ThreadAssistantMessagePart[] = []
      const sources: ThreadAssistantMessagePart[] = []
      for await (const delta of stream) {
        reasoning += delta.reasoning ?? ""
        text += delta.text ?? ""
        searching = delta.searching ?? searching
        if (delta.source) sources.push({ type: "source", sourceType: "url", id: delta.source.url, ...delta.source })
        drawing = delta.drawing ?? drawing
        if (delta.previewUrl) {
          if (session && unstable_assistantMessageId) {
            rememberPreview(session, unstable_threadId, unstable_assistantMessageId, delta.previewUrl)
          }
          if (!preview) extra.push({ type: "data", name: "activity", data: previewNotice })
          preview = true
        }
        if (delta.image) extra.push({ type: "image", image: delta.image, filename: "生成的图像" })
        if (delta.activity) extra.push({ type: "data", name: "activity", data: delta.activity })
        // 每次传累计内容，收到正文前保留思考块的生成状态。
        yield {
          metadata: { custom: { mode: "chat", effort: request.effort } },
          content: [
            ...(reasoning ? [{ type: "reasoning" as const, text: reasoning }] : []),
            ...(text ? [{ type: "text" as const, text }] : []),
            ...extra, ...sources,
            ...(drawing ? [{ type: "data" as const, name: "drawing", data: "" }] : []),
            ...(searching ? [{ type: "data" as const, name: "searching", data: searching }] : []),
          ],
        }
      }
      if (threadId && !abortSignal.aborted) report(session.accountId, threadId, "done")
    } catch (error) {
      if (threadId && !abortSignal.aborted) report(session.accountId, threadId, isAbortError(error) ? undefined : "failed")
      if (isAbortError(error)) return
      // 界面层捕获 ApiError，负责恢复草稿并提供相应操作。
      throw error
    } finally {
      if (threadId && (abortSignal.aborted || session !== getSession())) report(session.accountId, threadId)
      recovery?.release()
    }
  }
  return { run }
}

export const modelAdapter = createModelAdapter()
