import type { ChatModelRunResult, ThreadAssistantMessagePart } from "@assistant-ui/react"
import { ApiError, type ChatDelta } from "@/lib/types"
import { apiClient } from "@/lib/api/client"
import { getSession } from "@/lib/api/session"
import { isAbortError } from "@/lib/api/errors"
import { previewNotice, rememberPreview } from "@/lib/api/image-preview"
import { Driver } from "./driver"
import { applyPlan, invalid, updatePlan, workPrompt } from "./plan"
import {
  budgetError, clean, finishState, initialState, limits, partFor, publicError,
  type Phase, type TaskEvent, type TaskInput, type TaskState,
} from "./state"

export class Task {
  readonly input: TaskInput
  readonly state: TaskState
  private readonly controller = new AbortController()
  readonly signal: AbortSignal
  private readonly changed: () => void
  private readonly extra: ThreadAssistantMessagePart[] = []
  private answer = ""

  constructor(input: TaskInput, changed: () => void) {
    this.input = input
    this.state = initialState(input)
    this.changed = changed
    this.signal = AbortSignal.any([input.request.signal, this.controller.signal])
  }

  stop() {
    this.controller.abort()
  }

  async check() {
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
    if (delta.source) this.extra.push({ type: "source", sourceType: "url", id: delta.source.url, ...delta.source })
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
      ...this.state.calls.map(partFor), ...this.extra,
    ]
    if (this.answer) content.push({ type: "text", text: clean(this.answer, this.input.session) })
    return { content }
  }

  async run() {
    const state = this.state
    const { session, request } = this.input
    const deadline = setTimeout(() => this.controller.abort(budgetError()), limits.taskMs)
    const options = { ...request, signal: this.signal }
    const driver = new Driver(state, session, options, {
      declarations: [updatePlan],
      invoke: async (name, args) => name === updatePlan.name ? applyPlan(state, args) : invalid(),
      check: () => this.check(),
      report: delta => this.report(delta),
      changed: call => {
        if (!call) return
        const kind = !call.ended ? "call" : call.name === updatePlan.name && call.phase === "completed" ? "plan" : "result"
        this.event({ kind, callId: call.id, stepId: call.stepId })
      },
      openRound: () => {
        if (this.answer) this.event({ kind: "note", text: clean(this.answer, session) })
        this.answer = ""
        this.event({ kind: "request" })
      },
      pending: () => false,
      instructions: () => [],
      searchAllowed: () => true,
    })
    let phase: Phase = "completed"
    let failure: unknown
    try {
      await this.check()
      state.phase = "running"
      const stream = apiClient.streamChat({
        ...options, signal: driver.signal, task: driver, searchId: state.id,
        messages: [{ role: "system", content: workPrompt }, ...request.messages],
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
      if (state.steps.some(s => s.phase !== "completed")) phase = "failed"
    } catch (cause) {
      const error = driver.signal.aborted ? driver.signal.reason : cause
      if (isAbortError(error)) phase = "cancelled"
      else {
        phase = error instanceof TypeError || error instanceof ApiError &&
          (error.kind === "network" || error.message.includes("未完整返回")) ? "interrupted" : "failed"
        failure = error
      }
    } finally {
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
  const task = new Task(input, () => { dirty = true; wake?.() })
  const pending = task.run().catch(reason => { error = reason }).finally(() => { done = true; wake?.() })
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
    task.stop()
    await pending
  }
}
