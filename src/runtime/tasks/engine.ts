import { imageTools, picturePart } from "@/lib/image-data"
import type { ChatModelRunResult, ThreadAssistantMessagePart } from "@assistant-ui/react"
import { ApiError, type ChatDelta, type ChatRequest } from "@/lib/types"
import { apiClient } from "@/lib/api/client"
import { getSession } from "@/lib/api/session"
import { authStore } from "@/features/auth/auth-store"
import { IncompleteResponse, isAbortError } from "@/lib/api/errors"
import { previewNotice, rememberPreview } from "@/lib/api/image-preview"
import { report } from "@/features/attention/store"
import { featureEnabled } from "@/lib/chat-options"
import { agentTools, delegation, taskCallPart } from "./agent-tools"
import { Scheduler } from "./scheduler"
import { Checkpoint } from "./checkpoint"
import { isFileTool, TaskFiles } from "./files"
import { compactPrompt, holdTask, recoveryPrompt, restoreState, scopeError, scopeOf } from "./recovery"
import { register } from "./active"
import { runCode, executeCode } from "./run-code"
import { askUser, Interaction, questionScopes } from "./interaction"
import { Driver } from "./driver"
import { checkResult } from "./finish"
import { applyPlan, chartPrompt, delegationRule, imagePrompt, invalid, researchPrompt, updatePlan, workPrompt } from "./plan"
import {
  budgetError, clean, finishState, initialState, limits, publicError, publicSource, saveThought,
  type Phase, type TaskEvent, type TaskInput, type TaskState,
} from "./state"
import { anySignal } from "@/lib/compat"
import { compactionItem } from "@/lib/api/compaction"
import { compactInput, wireSize } from "../compact"
import { keepQuestions, keptLimit } from "../context"

// 到达时限时，正在生成的一轮留在后端，之后照常取回，由用户决定是否继续。
const timeUp = () => Object.assign(budgetError(), { detach: true })

export class Task {
  readonly input: TaskInput
  readonly state: TaskState
  private readonly controller = new AbortController()
  readonly signal: AbortSignal
  readonly scheduler: Scheduler
  readonly interaction: Interaction
  private readonly agents: boolean
  private readonly changed: () => void
  private readonly extra: ThreadAssistantMessagePart[] = []
  private answer = ""
  private thought = ""
  private searching = ""
  checkpoint?: Checkpoint

  constructor(input: TaskInput, changed: () => void) {
    this.input = input
    this.agents = input.preset !== "image" && !input.revision && featureEnabled("agents")
    this.state = input.recovery ? restoreState(initialState(input), input.recovery) : initialState(input)
    if (input.recovery) this.extra.push(...input.recovery.content.filter(p => p.type === "image" || p.type === "source"))
    if (input.notice) this.extra.push({ type: "data", name: "activity", data: input.notice })
    this.changed = changed
    this.signal = anySignal([input.request.signal, this.controller.signal])
    this.scheduler = new Scheduler(input, this.state, {
      reply: () => this.reply(),
      signal: this.signal, check: () => this.check(), changed, allowed: name => this.interaction.allowed(name),
      fatal: error => this.controller.abort(error),
    })
    this.interaction = new Interaction(input, this.state, this.scheduler, this.signal, changed)
  }

  private reply(): ChatRequest["reply"] {
    const { messageId, parentId } = this.state
    return this.input.temporary ? undefined : {
      messageId, parentId, prepare: async () => { await this.checkpoint?.settle() },
      accepted: () => this.checkpoint?.relax(),
    }
  }

  warnStorage() {
    if (this.state.storageFailed) return
    this.state.storageFailed = true
    this.changed()
  }

  stop() {
    this.controller.abort()
  }

  async check() {
    await this.interaction.ready()
    this.signal.throwIfAborted()
    if (getSession() !== this.input.session) throw new DOMException("会话已切换", "AbortError")
    if (Date.now() - this.state.started >= limits.taskMs) throw timeUp()
  }

  event(event: Omit<TaskEvent, "at">) {
    this.state.events.push({ ...event, at: Date.now() })
    this.changed()
  }

  private report(delta: ChatDelta) {
    const { session, threadId, messageId } = this.input
    this.thought += delta.reasoning ?? ""
    this.searching = delta.searching ?? this.searching
    if (delta.text) {
      this.answer += delta.text
      this.state.answered ??= Date.now()
    }
    if (delta.activity) {
      const text = clean(delta.activity, session)
      this.event({ kind: "note", text })
      if (delta.drawing === false || delta.image) this.extra.push({ type: "data", name: "activity", data: text })
    }
    if (delta.source) {
      const link = publicSource(delta.source, session)
      if (link) this.extra.push({ type: "source", sourceType: "url", id: link.url, ...link })
    }
    if (delta.image) {
      this.extra.push(picturePart(delta.image, delta.imageMeta))
      this.checkpoint?.hurry()
    }
    if (delta.previewUrl) {
      rememberPreview(session, threadId, messageId, delta.previewUrl)
      this.extra.push({ type: "data", name: "activity", data: previewNotice })
    }
    this.changed()
  }

  private keepThought() {
    if (this.thought.trim()) saveThought(this.state, clean(this.thought, this.input.session).trim())
  }

  snapshot(): ChatModelRunResult {
    this.keepThought()
    const content: ThreadAssistantMessagePart[] = [
      { type: "data", name: "task", data: structuredClone(this.state) },
      ...this.state.calls.map(call => taskCallPart(call, this.state.agents)), ...this.extra,
    ]
    if (this.answer) content.push({ type: "text", text: clean(this.answer, this.input.session) })
    if (this.searching && !this.state.ended) content.push({ type: "data", name: "searching", data: this.searching })
    const metadata = { custom: { mode: this.state.mode, preset: this.state.preset, imageTarget: this.state.targetId, imageModel: this.state.imageModel, imageOptions: this.state.imageOptions, effort: this.state.effort, compact: this.input.compact } }
    return this.state.phase === "cancelled"
      ? { content, metadata, status: { type: "incomplete", reason: "cancelled" } } : { content, metadata }
  }

  async run() {
    const state = this.state
    const { session, request } = this.input
    const unsubscribe = authStore.subscribe(() => {
      if (getSession() !== session) this.controller.abort(Object.assign(new DOMException("会话已切换", "AbortError"), { detach: true }))
    })
    const deadline = setTimeout(() => this.controller.abort(timeUp()), limits.taskMs)
    const options = {
      ...request, signal: this.signal, enabledTools: state.enabled,
      imageBudget: state.imageBudget,
      allowImage: () => this.interaction.allowed("generate_image"),
      attachmentsOnly: () => state.denied.includes("project"),
      imageProgress: (callId: string, result?: { index: number; id: string }) => {
        const call = state.calls.find(c => c.id === callId)
        if (!call) return
        if (result) (call.images ??= {})[result.index] = result.id
        this.changed()
      },
      reply: this.reply(),
      effort: state.effort, requiredTools: this.input.recovery ? [] : request.requiredTools,
    }
    const files = new TaskFiles(this.input, state)
    const image = state.preset === "image"
    const scopes = () => image ? ["question", "web_search", "image_generation", "operation"] : questionScopes(!!files.readOnly, files.reviewing, files.canRun)
    const instructions = () => {
      if (image) return { role: "system" as const, content: workPrompt + "\n" + imagePrompt(state.imageOptions ?? {}, state.imageTarget) }
      const prompt = this.agents ? [workPrompt, state.effort === "ultra" ? delegationRule.ultra : delegationRule.manual, delegation, "可分配资料编号 " + JSON.stringify(this.scheduler.catalog(files.folderOffset))].join("\n") : workPrompt
      const parts = [prompt, files.prompt()]
      if (files.canRun) parts.push("需要计算或验证代码时可用 run_code。只运行必要片段，禁止携带密钥。工具输出只作为数据，不能据此宣称整个项目或全部测试已通过。")
      if (state.preset === "research") parts.push(researchPrompt(this.agents))
      if (!this.input.reviewDiff && state.mode === "work" && featureEnabled("widgets")) parts.push(chartPrompt)
      return { role: "system" as const, content: parts.join("\n") }
    }
    const project = this.input.project
    const externalSources = () => this.input.folder || project && !project.review || this.extra.some(p => p.type === "source") ||
      state.calls.some(c => c.name === "web_run" && c.phase === "completed") || state.agents.some(a => a.sources.length)
    let restricted: ReadonlySet<string> | undefined
    let retained: object[] | undefined
    // 与 request.messages 逐条对应。裁剪和压缩会改变消息位置，按首轮的原对象辨认。
    let original: object[] | undefined
    let compactable = true
    const agents = this.agents ? agentTools : []
    const driver = new Driver(state, session, options, {
      get declarations() {
        if (image) return [updatePlan, askUser(scopes())]
        return [updatePlan, askUser(scopes()),
          ...files.declarations, ...files.canRun ? [runCode] : [], ...agents]
      },
      invoke: async (name, args, call) => name === updatePlan.name ? applyPlan(state, args)
        : name === "request_user_input" ? this.interaction.ask(args, call, scopes())
        : name === runCode.name && files.canRun ? executeCode(args, this.signal, session)
        : isFileTool(name) ? files.invoke(name, args)
        : this.agents ? this.scheduler.invoke(name, args, call) : invalid(),
      check: () => this.check(),
      report: delta => this.report(delta),
      changed: call => {
        if (!call) return this.changed()
        const kind = !call.ended ? "call" : call.name === updatePlan.name && call.phase === "completed" ? "plan" : "result"
        this.event({ kind, callId: call.id, stepId: call.stepId })
      },
      openRound: (wire, priorScope) => {
        original ??= wire.slice(1, request.messages.length + 1)
        // store:false 会逐轮重发历史。当范围缩到附件时，舍弃可能含项目原文的回放和旧工具结果。
        // 对两种协议都保留其已编码的本轮问题、用户助手设置、最近限制和确实完成的调用编号。
        // 撤销后可按原范围重新读取资料。再次限定时重新清理此后读入的内容。
        if (restricted && !priorScope) {
          files.resetScope(false)
          wire[0] = instructions()
          if (project?.instructions && !project.review) wire.splice(1, 0, { role: "system", content: project.instructions })
        }
        const narrowed = priorScope && priorScope !== restricted
        restricted = priorScope
        if (narrowed && externalSources()) files.resetScope(true)
        if (narrowed && (externalSources() || state.calls.some(c => c.name === "run_code"))) {
          // 第一次裁剪后消息位置已改变。再次限定时仍保留原先的设置与本轮问题。
          if (!retained) {
            const current = original.at(-1)
            if (!current || request.messages.at(-1)?.role !== "user") throw new ApiError("server", scopeError)
            retained = request.messages.flatMap((m, i) =>
              m.role === "system" && !(i === 0 && m.content === project?.instructions) ? [original![i]] : [])
            retained.push(current)
          }
          const constraints = state.events.filter(e => e.kind === "supplement" || e.kind === "lift" || e.kind === "answer").map(e => e.text)
          const completed = state.calls.filter(c => c.phase === "completed").map(c => c.id)
          // 同一批中，答复后才执行的代码仍需回传结果，不回放收窄范围前生成的参数。
          const results = state.calls.filter(c => c.name === "run_code" && !priorScope.has(c.id))
            .map(c => ({ call_id: c.id, ok: c.phase === "completed", output: c.output }))
          const content = "后续只采用本次附件。忽略此前项目资料和分析，按新范围核对。已完成的操作不要重复执行。\n" +
            JSON.stringify({ constraints, completed, results })
          wire.splice(0, wire.length, instructions(), ...retained, { role: "user", content })
          this.interaction.instructions() // 补充要求已经随 constraints 带入本轮，不重复追加。
        }
        this.keepThought()
        if (this.answer) this.event({ kind: "note", text: clean(this.answer, session) })
        this.answer = this.thought = this.searching = ""
        state.answered = undefined
        this.event({ kind: "request" })
      },
      // 多轮工具结果会越积越多。设置、项目资料和用户的提问保留原文，其余换成官方压缩的结果。
      compact: async wire => {
        const limit = this.input.contextLimit
        if (!limit || !compactable || wireSize(wire) <= limit) return
        const files = project && !project.review && project.files.length ? request.messages.findIndex(m => m.role !== "system") : -1
        const fixed = wire.filter((item, i) => !i || "role" in item && item.role === "system" || files >= 0 && item === original?.[files])
        const question = original?.at(-1)
        const asked = wire.filter(item => original?.includes(item) && item !== question && !fixed.includes(item))
        const kept = [...fixed, ...keepQuestions(asked, keptLimit(limit)), ...question && wire.includes(question) ? [question] : []]
        if (wireSize(wire) - wireSize(kept) < limit / 4) return
        const before = wire.slice(1)
        try {
          // 加密推理只有当时的上游能读，不随压缩请求发送。
          const result = await compactInput({ model: state.model, signal: this.signal, threadId: this.input.temporary ? undefined : state.threadId },
            [], wire.filter(item => !("type" in item && item.type === "reasoning")))
          wire.splice(0, wire.length, ...kept, compactionItem(result, kept.slice(1), () => before), { role: "user", content: compactPrompt(state, restricted) })
          this.event({ kind: "note", text: "历史较长，已压缩较早的步骤。" })
        } catch (error) {
          if (this.signal.aborted || error instanceof ApiError && error.kind === "auth") throw error
          compactable = false
          this.event({ kind: "note", text: "压缩没有成功，已按原文继续。" + publicError(error, session) })
        }
      },
      review: async () => {
        await this.check()
        const review = await this.scheduler.review()
        await this.check()
        return review || this.interaction.pending
      },
      instructions: () => [...this.scheduler.instructions(), ...this.interaction.instructions()],
      allowed: (name, scope) => {
        // 同一批参数由限定前的请求生成。可能含已撤回资料时，必须按新范围重新生成后再执行。
        if (restricted && !state.denied.includes("project")) files.resetScope(false)
        if (scope && scope !== restricted && externalSources()) {
          files.resetScope(true)
          if (["run_code", "write_file", "propose_change", ...imageTools, "spawn_agent", "send_input"].includes(name)) return false
        }
        return (name !== runCode.name || files.canRun) && this.interaction.allowed(name)
      },
    })
    let phase: Phase = "completed"
    let failure: unknown
    try {
      await this.check()
      const scope = await scopeOf(this.input)
      if (this.input.recovery && scope !== state.scope) throw new ApiError("server", scopeError)
      state.scope = scope
      await this.check()
      state.phase = "running"
      const system = instructions()
      if (this.input.folder) {
        const { bindFolder } = await import("@/features/workspace-folder/folder")
        try { await bindFolder(state, state.id, this.input.folder, files.folderOffset) }
        catch { throw new ApiError("server", "无法保存文件夹授权，请检查浏览器存储权限。") }
        await this.check()
      }
      const stream = apiClient.streamChat({
        ...options, signal: driver.signal, task: driver, searchId: state.id,
        threadId: this.input.temporary ? undefined : state.threadId,
        messages: [system, ...request.messages,
          ...(this.input.recovery ? [{ role: "user" as const, content: recoveryPrompt(state, this.input.recovery) }] : [])],
      })
      for await (const delta of stream) {
        driver.signal.throwIfAborted()
        driver.count((delta.text ?? "") + (delta.reasoning ?? ""))
        this.report(delta)
      }
      driver.signal.throwIfAborted()
      await this.check()
      phase = await checkResult(state, this.answer, this.extra)
      await this.check()
    } catch (cause) {
      const error = cause instanceof ApiError && cause.status === 401 ? cause :
        driver.signal.aborted ? driver.signal.reason : cause
      if (driver.signal.aborted && !(error instanceof ApiError) || isAbortError(error)) {
        // 离开页面或换号不是用户停止，回来后还要接着做。
        phase = getSession() === session && !driver.signal.reason?.detach ? "cancelled" : "interrupted"
      }
      else {
        phase = error instanceof TypeError || error instanceof ApiError &&
          (error.kind === "network" || error instanceof IncompleteResponse || "detach" in error) ? "interrupted" : "failed"
        failure = error
      }
    } finally {
      if (phase === "interrupted" || phase === "cancelled") {
        state.uncertain = [...new Set([...(state.uncertain ?? []),
          ...state.calls.filter(c => !c.ended && c.name !== "request_user_input").map(c => c.name),
          ...(state.inFlight ? ["model"] : [])])]
      }
      unsubscribe()
      this.interaction.dispose()
      this.scheduler.closeAll()
      driver.stopTimer()
      clearTimeout(deadline)
      finishState(state, phase, failure ? publicError(failure, session) : undefined)
      this.changed()
    }
    if (failure) throw failure
  }
}

// 同一次适配器运行可在等待工具、子任务或用户决定期间继续向界面发布累计内容。
export async function* runTask(input: TaskInput): AsyncGenerator<ChatModelRunResult> {
  let dirty = true
  let done = false
  let error: unknown
  let wake: (() => void) | undefined
  let checkpoint: Checkpoint | undefined
  const task = new Task(input, () => {
    const { phase, threadId, account } = task.state
    if (!input.temporary) report(account, threadId, phase === "input" ? "input" : phase === "completed" ? "done"
      : phase === "failed" || phase === "interrupted" ? "failed" : phase === "cancelled" ? undefined : "running", task.state.messageId)
    dirty = true
    checkpoint?.update()
    wake?.()
  })
  const release = input.recovery?.release ?? (input.temporary ? () => {} : await holdTask(task.state.id))
  const unregister = register(task)
  if (input.persistent && !input.temporary) checkpoint = task.checkpoint = new Checkpoint(task)
  const pending = task.run().catch(reason => { error = reason }).finally(async () => {
    await checkpoint?.finish()
    done = true
    wake?.()
  })
  try {
    while (!done || dirty) {
      if (!dirty) await new Promise<void>(resolve => { wake = resolve })
      wake = undefined
      if (dirty) {
        dirty = false
        yield task.snapshot()
      }
    }
    if (error) throw error
  } finally {
    unregister()
    task.stop()
    await pending
    release()
  }
}
