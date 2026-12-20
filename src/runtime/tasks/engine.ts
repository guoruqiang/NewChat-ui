import type { ChatModelRunResult, ThreadAssistantMessagePart } from "@assistant-ui/react"
import { ApiError, type ChatDelta } from "@/lib/types"
import { apiClient } from "@/lib/api/client"
import { getSession } from "@/lib/api/session"
import { authStore } from "@/features/auth/auth-store"
import { IncompleteResponse, isAbortError } from "@/lib/api/errors"
import { previewNotice, rememberPreview } from "@/lib/api/image-preview"
import { featureEnabled } from "@/lib/chat-options"
import { agentTools, delegation, taskCallPart } from "./agent-tools"
import { Scheduler } from "./scheduler"
import { Checkpoint } from "./checkpoint"
import { isFileTool, TaskFiles } from "./files"
export { takeRevision } from "@/features/artifacts/grant"
import { holdTask, recoveryPrompt, restoreState, scopeError, scopeOf } from "./recovery"
import { register } from "./active"
import { askCodeUser, askUser, Interaction } from "./interaction"
import { Driver } from "./driver"
import { applyPlan, invalid, updatePlan, workPrompt } from "./plan"
import {
  budgetError, clean, finishState, initialState, limits, publicError, publicSource,
  type Phase, type TaskEvent, type TaskInput, type TaskState,
} from "./state"

export class Task {
  readonly input: TaskInput
  readonly state: TaskState
  private readonly controller = new AbortController()
  readonly signal: AbortSignal
  readonly scheduler: Scheduler
  readonly interaction: Interaction
  private readonly agents = featureEnabled("agents")
  private readonly changed: () => void
  private readonly extra: ThreadAssistantMessagePart[] = []
  private answer = ""

  constructor(input: TaskInput, changed: () => void) {
    this.input = input
    this.state = input.recovery ? restoreState(initialState(input), input.recovery) : initialState(input)
    if (input.recovery) this.extra.push(...input.recovery.content.filter(p => p.type === "image" || p.type === "source"))
    this.changed = changed
    this.signal = AbortSignal.any([input.request.signal, this.controller.signal])
    this.scheduler = new Scheduler(input, this.state, {
      signal: this.signal, check: () => this.check(), changed, allowed: name => this.interaction.allowed(name),
      fatal: error => this.controller.abort(error),
    })
    this.interaction = new Interaction(input, this.state, this.scheduler, this.signal, changed)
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
    if (Date.now() - this.state.started >= limits.taskMs) throw budgetError()
  }

  event(event: Omit<TaskEvent, "at">) {
    this.state.events.push({ ...event, at: Date.now() })
    this.changed()
  }

  private report(delta: ChatDelta) {
    const { session, threadId, messageId } = this.input
    if (delta.text) this.answer += delta.text
    if (delta.activity) this.event({ kind: "note", text: clean(delta.activity, session) })
    if (delta.source) {
      const link = publicSource(delta.source, session)
      if (link) this.extra.push({ type: "source", sourceType: "url", id: link.url, ...link })
    }
    if (delta.image) this.extra.push({ type: "image", image: delta.image, filename: "生成的图像" })
    if (delta.previewUrl) {
      rememberPreview(session, threadId, messageId, delta.previewUrl)
      this.extra.push({ type: "data", name: "activity", data: previewNotice })
    }
    this.changed()
  }

  snapshot(): ChatModelRunResult {
    const content: ThreadAssistantMessagePart[] = [
      { type: "data", name: "task", data: structuredClone(this.state) },
      ...this.state.calls.map(call => taskCallPart(call, this.state.agents)), ...this.extra,
    ]
    if (this.answer) content.push({ type: "text", text: clean(this.answer, this.input.session) })
    return this.state.phase === "cancelled"
      ? { content, status: { type: "incomplete", reason: "cancelled" } } : { content }
  }

  async run() {
    const state = this.state
    const { session, request } = this.input
    const unsubscribe = authStore.subscribe(() => {
      if (getSession() !== session) this.stop()
    })
    const deadline = setTimeout(() => this.controller.abort(budgetError()), limits.taskMs)
    const options = {
      ...request, signal: this.signal, enabledTools: state.enabled,
      effort: state.effort, requiredTools: this.input.recovery ? [] : request.requiredTools,
    }
    const files = new TaskFiles(this.input, state)
    const driver = new Driver(state, session, options, {
      declarations: [updatePlan, state.mode === "code" ? askCodeUser : askUser, ...files.declarations, ...(this.agents ? agentTools : [])],
      invoke: async (name, args, call) => name === updatePlan.name ? applyPlan(state, args)
        : name === askUser.name ? this.interaction.ask(args, call)
        : isFileTool(name) ? files.invoke(name, args)
        : this.agents ? this.scheduler.invoke(name, args, call) : invalid(),
      check: () => this.check(),
      report: delta => this.report(delta),
      changed: call => {
        if (!call) return this.changed()
        const kind = !call.ended ? "call" : call.name === updatePlan.name && call.phase === "completed" ? "plan" : "result"
        this.event({ kind, callId: call.id, stepId: call.stepId })
      },
      openRound: () => {
        if (this.answer) this.event({ kind: "note", text: clean(this.answer, session) })
        this.answer = ""
        this.event({ kind: "request" })
      },
      review: async () => {
        await this.check()
        const review = await this.scheduler.review()
        await this.check()
        return review || this.interaction.pending
      },
      instructions: () => [...this.scheduler.instructions(), ...this.interaction.instructions()],
      allowed: name => this.interaction.allowed(name),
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
      const prompt = this.agents ? [workPrompt, delegation, "可分配资料编号 " + JSON.stringify(this.scheduler.catalog())].join("\n") : workPrompt
      const stream = apiClient.streamChat({
        ...options, signal: driver.signal, task: driver, searchId: state.id,
        messages: [{ role: "system", content: prompt + "\n" + files.prompt() }, ...request.messages,
          ...(this.input.recovery ? [{ role: "user" as const, content: recoveryPrompt(state, this.input.recovery) }] : [])],
      })
      for await (const delta of stream) {
        driver.signal.throwIfAborted()
        driver.count((delta.text ?? "") + (delta.reasoning ?? ""))
        if (!delta.reasoning || delta.text) this.report(delta)
      }
      driver.signal.throwIfAborted()
      await this.check()
      if (!this.answer.trim() && !this.extra.some(part => part.type === "image")) {
        throw new ApiError("server", "模型未返回可显示的内容，请重试。")
      }
      if (state.steps.some(s => s.phase !== "completed") ||
          state.calls.findLast(c => c.name === "write_file" || c.name === "propose_change")?.phase === "failed") phase = "failed"
    } catch (cause) {
      const error = cause instanceof ApiError && cause.status === 401 ? cause :
        driver.signal.aborted ? driver.signal.reason : cause
      if (driver.signal.aborted && !(error instanceof ApiError) || isAbortError(error)) phase = getSession() === session ? "cancelled" : "interrupted"
      else {
        phase = error instanceof TypeError || error instanceof ApiError &&
          (error.kind === "network" || error instanceof IncompleteResponse) ? "interrupted" : "failed"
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
  const task = new Task(input, () => { dirty = true; checkpoint?.update(); wake?.() })
  const release = input.recovery?.release ?? (input.temporary ? () => {} : await holdTask(task.state.id))
  const unregister = register(task)
  if (input.persistent && !input.temporary) checkpoint = new Checkpoint(task)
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
