import { validImageOptions } from "@/lib/image-options"
import { imageRefs } from "./image-refs"
import { parseUsage, recordUsage } from "@/features/usage/store"
import { showAccepted } from "@/lib/image-progress"
import { onHistoryRemoval } from "@/lib/storage"
import { report } from "@/features/attention/store"
import { isPartialRevision, takeRevision } from "@/features/artifacts/grant"
import { unavailable } from "@/features/artifacts/types"
import { VisionRequiredError } from "@/lib/types"
import { createSuggestionAdapter, type ChatModelAdapter, type SuggestionAdapterGenerateOptions,
  type ThreadMessage, type ThreadSuggestion } from "@assistant-ui/react"
import { modelParameters } from "@/config/models"
import { getSession } from "@/lib/api/session"
import { expireSession } from "@/features/auth/auth-store"
import { requestWithKey } from "@/lib/api/http"
import { modelCatalog } from "@/lib/model-catalog"
import { featureEnabled, getImageModel, requiredTools, searchMode, taskIssue, taskMode, toolOptions } from "@/lib/chat-options"
import { readProjects } from "@/lib/projects"
import { supportsImages } from "@/features/attachments/models"
import { apiClient } from "@/lib/api/client"
import { apiError, emptyResultError, isAbortError, isCallFailure, readJson, serverDetail } from "@/lib/api/errors"
import { ApiError, type ChatRequest, type Session, type TaskMode } from "@/lib/types"
import { rememberPreview } from "@/lib/api/image-preview"
import type { TaskState } from "./tasks/state"
import { compactPlan, compactReader, contextEstimate, contextHistory, contextSettings, keptLimit, latestCompact, reviewPrompt, takeContext, type Compact } from "./context"
import { ReplyContent } from "./reply-content"
import { ReplyDraft } from "./reply-draft"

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

const compactedNotice = "已压缩此前的对话。"

export function modelForRun({ runConfig, context }: Pick<Parameters<ChatModelAdapter["run"]>[0], "runConfig" | "context">) {
  return runConfig.custom?.scheduled && typeof runConfig.custom.model === "string"
    ? runConfig.custom.model : context.config?.modelName
}

export function createModelAdapter(projectId?: () => unknown, getThreadId?: () => string, locked = () => false): ChatModelAdapter {
  const run: ChatModelAdapter["run"] = async function* ({
    messages, abortSignal, context, runConfig, unstable_threadId, unstable_assistantMessageId, unstable_parentId,
  }) {
    const model = modelForRun({ runConfig, context })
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
    const { contextLimit, reasoningEfforts, sendTemperature } = modelParameters(selected ?? undefined)
    const effort = typeof runConfig.custom?.effort === "string" ? runConfig.custom.effort : context.config?.reasoningEffort
    const required = requiredTools(runConfig.custom)
    const reviewDiff = messages.at(-1)?.metadata.custom.reviewDiff === true
    const runOutput = messages.at(-1)?.metadata.custom.runOutput === true
    const choice = recovery ? recovery.state.preset : runConfig.custom?.preset
    const preset = !reviewDiff && !runOutput && runConfig.custom?.mode !== "code" &&
      (choice === "research" || choice === "image") ? choice : undefined
    if (preset === "research" && !required.includes("web_search")) required.push("web_search")
    let draft: ReplyDraft | undefined
    let accepted: (() => void) | undefined
    try {
      if (!model) throw new ApiError("model", "请先选择可用模型。")
      if (snapshot && snapshot.model !== model) throw new ApiError("model", "模型已切换，请确认后重试。")
      const reader = compactReader(session, selected ?? undefined)
      let compact = latestCompact(messages, reader, runConfig.custom?.compact)
      async function compress(until: string, task?: TaskMode): Promise<Compact> {
        if (!reader) throw new ApiError("server", "只有使用 Responses 接口的 OpenAI 模型支持压缩。")
        const { compactHistory } = await import("./compact")
        const older = messages.slice(0, messages.findIndex(m => m.id === until) + 1)
        return { ...reader, until, kept: keptLimit(contextLimit), ...await compactHistory({ model: reader.model, threadId: threadId || undefined, signal: abortSignal },
          contextHistory(older, { contextCount: settings.contextCount, systemPrompt: settings.systemPrompt }, undefined, task, [], compact), contextLimit), at: Date.now() }
      }
      const compacting = [{ type: "data" as const, name: "compacting", data: "" }]
      // 用户要求压缩时没有新问题，只留下压缩结果和一行说明。
      if (runConfig.custom?.mode === "compact") {
        const task = taskMode(runConfig.custom.from)
        const plan = compactPlan(messages, task, compact)
        yield { metadata: { custom: { mode: "compact", from: task } }, content: compacting }
        if (!plan) throw new ApiError("server", "没有可以压缩的内容。")
        compact = await compress(plan.until, task)
        yield { metadata: { custom: { mode: "compact", compact } }, content: [{ type: "data", name: "activity", data: compactedNotice }] }
        if (threadId) report(session!.accountId, threadId)
        return
      }
      if (required.some(tool => !enabled[tool])) throw new ApiError("server", "当前模型未启用该工具，请切换模型或关闭工具。")
      const grant = takeRevision(runConfig)
      const revision = grant?.revision
      let imageEdit: ChatRequest["imageTask"]
      if (grant?.imageEdit || runConfig.custom?.imageEdit) {
        const { directImageTask } = await import("@/lib/api/images")
        const part = messages.at(-1)?.content[0]
        if (!grant?.imageEdit || part?.type !== "text" || !enabled.image_generation)
          throw new ApiError("server", "请回到图片预览重新框选区域。")
        imageEdit = await directImageTask(grant.imageEdit, imageRefs(messages), part.text)
      }
      const selectedMode = imageEdit ? undefined : taskMode(preset ? "work" : runConfig.custom?.mode)
      if (preset && (!selectedMode || preset === "image" && !enabled.image_generation)) throw new ApiError("server", "当前模型未启用该工具，请切换模型或关闭工具。")
      if (!imageEdit && (runConfig.custom?.revision || isPartialRevision(messages, messages.length - 1)) &&
          (!revision || selectedMode !== "work")) throw new ApiError("server", unavailable)
      // 导入的只读标记只能收窄授权。轻度重试仍用普通请求，仅提交本轮差异。
      const plainReview = reviewDiff && !selectedMode
      const isolated = revision || imageEdit || plainReview
      const id = isolated || locked() ? undefined : projectId?.()
      const saved = snapshot ? snapshot.project :
        id && session ? (await readProjects(session.accountId)).find(p => p.id === id) : undefined
      const memory = !isolated && threadId && !locked() && featureEnabled("memory")
        ? await (await import("@/lib/memories")).readMemories(session.accountId) : []
      if (session !== getSession() || abortSignal.aborted) return
      const scope = isolated ? messages.slice(-1) : messages
      const project = isolated || locked() ? undefined : saved
      const memories = !locked() && featureEnabled("memory") ? memory : []
      const assemble = () => contextHistory(scope, isolated ? {} : settings, project, selectedMode, memories, compact)
      let history = assemble()
      let notice: string | undefined
      // 用户在提醒后选择照样发送时不压缩。渠道已拒绝过长的请求时必须压缩。只按字数判断时，能省下的太少就不压缩，压缩失败也照原样发送。
      const force = runConfig.custom?.compact === true
      const { count, rest, plan } = isolated ? { count: 0, rest: 0 }
        : force ? { count: 0, rest: 0, plan: compactPlan(messages.slice(0, -1), selectedMode, compact) }
        : contextEstimate(messages, contextLimit, settings, project, selectedMode, memories, { compact, reader: runConfig.custom?.keepAll ? undefined : reader })
      const chosenEffort = enabled.reasoning && effort && reasoningEfforts.includes(effort) ? effort : undefined
      // 与出错时写入的字段一致，重新打开后重试仍沿用原提问的必用工具和模式。
      const custom: Record<string, unknown> = { mode: "chat", effort: chosenEffort, requiredTools: required, preset: runConfig.custom?.preset }
      // 临时聊天没有 threadId，不写入本机。
      const archive = threadId && unstable_parentId && unstable_assistantMessageId
        ? { account: session.accountId, threadId, parentId: unstable_parentId, messageId: unstable_assistantMessageId } : undefined
      if (plan && (force || count - rest > contextLimit / 10)) {
        yield { content: compacting }
        // 压缩期间关闭网页，回来后这条提问仍有说明和重试入口。
        if (archive) draft = new ReplyDraft(archive)
        draft?.update([{ type: "data", name: "activity", data: "回答前先压缩此前的对话。" }], { ...custom, mode: selectedMode ?? "chat" })
        try {
          compact = await compress(plan.until, selectedMode)
          history = assemble()
          notice = compactedNotice
          yield { metadata: { custom: { compact } }, content: compacting }
        } catch (error) {
          if (force || abortSignal.aborted || error instanceof ApiError && error.kind === "auth") throw error
          notice = "压缩没有成功，已按原文发送。" + (error instanceof ApiError ? serverDetail(error) || error.message : "")
        }
      }
      if (plainReview) history.unshift({ role: "system", content: reviewPrompt })
      if (!supportsImages(model) && history.some(({ content }) => Array.isArray(content))) {
        throw new VisionRequiredError()
      }
      const refs = !isolated && enabled.image_generation
        ? imageRefs(runOutput || reviewDiff ? messages.slice(-1) : messages, recovery?.content) : undefined
      const imageModel = recovery?.state.imageModel ?? (preset === "image" && typeof runConfig.custom?.imageModel === "string"
        ? runConfig.custom.imageModel : getImageModel())
      const imageOptions = preset === "image" ? validImageOptions(recovery ? recovery.state.imageOptions
        : runConfig.custom?.imageOptions, imageModel) : undefined
      const target = preset === "image" && runConfig.custom?.imageTarget
      const imageTarget = recovery?.state.imageTarget ?? (target ? refs?.find(ref => ref.imageId === target)?.id : undefined)
      if (target && !imageTarget) throw new ApiError("server", "原图已不在当前对话分支，请重新选择。")
      const reply = new ReplyContent(session?.apiKey)
      if (notice) reply.note(notice)
      // 对话里已有的摘要不重复保存。
      if (messages.some(m => m.metadata.custom.compact === compact)) compact = undefined
      custom.compact = compact
      const request: ChatRequest = {
        model,
        protocol: enabled.protocol,
        imageTask: imageEdit, enabledTools: isolated ? [] : enabled.enabledTools,
        imageModel,
        builtinSearch,
        onSearchMode: mode.setValue,
        editableImages: refs?.map(ref => ({ ...ref, current: ref.imageId.startsWith(messages.at(-1)?.id + ":") })), imageTotal: refs?.length, imageAgent: preset === "image",
        imageTarget, imageOptions,
        viewImages: preset === "image" && supportsImages(model),
        requiredTools: required,
        threadId: threadId || undefined,
        imagePreview: featureEnabled("imagePreview"), imageMessageId: unstable_assistantMessageId,
        reply: threadId && unstable_parentId && unstable_assistantMessageId ? {
          parentId: unstable_parentId, messageId: unstable_assistantMessageId, custom,
          prepare: async () => reply.save(),
          accepted: () => {
            draft?.relax()
            accepted ??= showAccepted(unstable_assistantMessageId)
          },
        } : undefined,
        searchId: unstable_threadId || messages[0]?.id,
        searchInput: enabled.web_search && !isolated ? recentText(messages, settings.contextCount) : undefined,
        effort: chosenEffort,
        signal: abortSignal,
        messages: history,
        temperature: sendTemperature ? settings.temperature : undefined,
      }
      if (runConfig.custom?.resumeTask === true && (!recovery || !selectedMode || !session)) throw new ApiError("server", "无法读取已保存的任务。")
      if (selectedMode && session) {
        if (taskIssue(selected ?? undefined)) throw new ApiError("server", "当前模型不支持任务工具，请切换模型或返回聊天。")
        const { runTask } = await import("./tasks/engine")
        await draft?.close()
        yield* runTask({
          reviewDiff, folder: !reviewDiff && selectedMode === "code" ? snapshot?.folder : undefined,
          mode: selectedMode, preset, ...grant, compact, notice, contextLimit: reader && contextLimit, request, session, project, messages: scope, temporary: !projectId, persistent: !!getThreadId, recovery,
          threadId: unstable_threadId || getThreadId?.() || messages[0]?.id || crypto.randomUUID(),
          messageId: unstable_assistantMessageId || crypto.randomUUID(),
        })
        return
      }
      const stream = apiClient.streamChat(request)
      if (archive) draft ??= new ReplyDraft(archive)
      for await (const delta of stream) {
        reply.add(delta)
        if (delta.previewUrl && session && unstable_assistantMessageId) {
          rememberPreview(session, unstable_threadId, unstable_assistantMessageId, delta.previewUrl)
        }
        const content = reply.parts
        draft?.update(content, custom)
        yield { metadata: { custom: { mode: "chat", effort: chosenEffort, compact } }, content }
      }
      if (threadId && !abortSignal.aborted) report(session.accountId, threadId, "done", unstable_assistantMessageId)
    } catch (error) {
      if (threadId && !abortSignal.aborted) report(session.accountId, threadId, isAbortError(error) ? undefined : "failed")
      if (isAbortError(error)) return
      // 界面层捕获 ApiError，负责恢复草稿并提供相应操作。
      throw error
    } finally {
      accepted?.()
      // 必须先于运行时写入最终结果完成，否则旧存档会覆盖完整回答。
      await draft?.close()
      if (threadId && (abortSignal.aborted || session !== getSession())) report(session.accountId, threadId)
      recovery?.release()
    }
  }
  return { run }
}

export const modelAdapter = createModelAdapter()

export type TextRequest = { session: Session; model: string; chat: boolean; threadId?: string }

export async function requestText({ session, model, chat, threadId }: TextRequest, prompt: string, failure: string, signal?: AbortSignal) {
  const input = [{ role: "user", content: prompt }]
  signal?.throwIfAborted()
  let active = true
  const stop = onHistoryRemoval(session.accountId, undefined, () => { active = false })
  let data
  let response: Response
  try {
    response = await requestWithKey(session, chat ? "/v1/chat/completions" : "/v1/responses", {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, store: false, ...chat ? { messages: input } : { input } }),
    })
    data = await readJson(response)
  } finally {
    stop()
    if (active) await recordUsage(session, model, threadId, parseUsage(data?.usage))
  }
  if (isCallFailure(data)) throw apiError(data, response.status)
  const content = Array.isArray(data?.output) && data.output.find((o: { type: string } | null) => o?.type === "message")?.content
  const text = chat ? data?.choices?.[0]?.message?.content :
    data?.output_text ?? (Array.isArray(content) && content.find(p => p?.type === "output_text")?.text)
  if (typeof text !== "string" || !text.trim()) {
    throw emptyResultError(response.status, data) ?? new ApiError("server", failure, response.status)
  }
  return text
}

/** 为一条已完成的回答生成追问建议。出错时返回一条只供显示的说明。 */
export async function suggestFollowUps(run: TextRequest, messages: readonly ThreadMessage[], signal?: AbortSignal): Promise<ThreadSuggestion[]> {
  const last = messages.at(-1)
  if (run.session !== getSession() || last?.role !== "assistant" || last.status.type !== "complete") return []
  if (last.content.some(part => part.type === "data" && part.name === "task" &&
    (part.data as TaskState).phase !== "completed")) return []
  const adapter = createSuggestionAdapter({
    count: 3, maxMessages: 2, instructions: "给出 3 个简短的后续问题，每行一个",
    async complete({ prompt, signal }) {
      return (await requestText(run, prompt, "无法生成追问建议。", signal)).split("\n")
    },
  })
  try {
    // createSuggestionAdapter 的 generate 返回 Promise，接口也允许其他适配器返回生成器。
    const results = await (adapter.generate({ messages, signal: signal ?? new AbortController().signal }) as Promise<readonly ThreadSuggestion[]>)
    return results.map(({ prompt }) => ({ prompt, custom: { messageId: last.id } }))
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) expireSession(run.session, undefined, error)
    if (signal?.aborted || isAbortError(error) || run.session !== getSession()) return []
    // 上游会吞掉抛出的异常。随当前回答返回说明，界面仅显示错误，不能点击发送。
    const detail = error instanceof ApiError ? serverDetail(error) || error.message : ""
    return [{ prompt: "", custom: { messageId: last.id, error: detail } }]
  }
}

export function textRun(model?: string): TextRequest | undefined {
  const session = getSession()
  if (!session || !model) return
  return { session, model, chat: modelCatalog(session).snapshot().models.find(m => m.id === model)?.protocol === "chat" }
}

// 运行时安装适配器时也会为旧回答调用 generate。只有开启后启动的成功轮次可消费一次。
export function createFollowUps(threadId?: () => string | undefined) {
  let pending: TextRequest | undefined
  return {
    start(model?: string) { pending = textRun(model) ?? pending },
    async generate({ messages, signal }: SuggestionAdapterGenerateOptions) {
      const run = pending
      pending = undefined
      return run ? suggestFollowUps({ ...run, threadId: threadId?.() }, messages, signal) : []
    },
  }
}
