import { imageTools } from "@/lib/image-data"
import type { QuoteInfo } from "@assistant-ui/react"
import { quotedText } from "../context"
import { defineTool } from "./agent-tools"
import { invalid, success, type Outcome, type Values } from "./plan"
import { clean, type Invocation, type TaskInput, type TaskState } from "./state"
import type { Scheduler } from "./scheduler"

const scopes = ["question", "web_search", "image_generation", "write_file", "delegate", "operation"]
const codeScopes = scopes.map(s => s === "write_file" ? "propose_change" : s)
const reviewScopes = scopes.filter(s => s !== "write_file")
export const askUser = (options: string[]) => defineTool("request_user_input",
  "需要真实选择或授权时暂停主任务，先询问再行动。question 为要用户回答的问题，options 为备选项，可空。scope 指待授权操作或普通问题 question。收到拒绝后不得执行对应操作。", {
    question: { type: "string" }, options: { type: "array", items: { type: "string" } },
    scope: { type: "string", enum: options },
  }, ["question", "scope"])

export function questionScopes(readOnly: boolean, code: boolean, canRun: boolean) {
  const options = readOnly ? reviewScopes : code ? codeScopes : scopes
  return canRun ? [...options, "run_code"] : options
}

export type Decision = { id: string; question: string; options: string[]; scope: string }

// 只认整句的明确限定。问句、条件句和「不仅附件」这类说法交给模型理解，不改变执行权限。
const lead = "(?:请|麻烦|后续|接下来|之后|以后|现在|从现在起|下面)*"
const end = "[，,。；;！!\\n]?$"
const attachmentsOnly = [
  new RegExp("^" + lead + "(?:只|仅)(?:采用|用|看|依据|参考|使用|根据)?(?:本次|这些|上传的)?附件(?:中|里)?(?:的)?(?:内容|资料|数据|信息)?(?:即可|就行|就好)?" + end),
  /^(?:please )?(?:only use|use only|only rely on|rely only on)(?: the)? attachments?(?: only)?[.!,;\n]?$/i,
  /^(?:please )?attachments? only[.!,;\n]?$/i,
]
const noImage = [
  new RegExp("^" + lead + "(?:不再|禁止|不要|不用|停止|不得|别|无需|不需要)再?(?:生图|改图|画图|生成图片|生成图像|修改图片|修改图像)了?" + end),
  /^(?:please )?(?:do not|don't|never) (?:generate|create|edit|draw) (?:any )?(?:images?|pictures?)[.!,;\n]?$/i,
]
const noWeb = [
  new RegExp("^" + lead + "(?:不再|禁止|不要|不用|停止|不得|别|关闭|无需|不需要)再?(?:使用|进行|去)?(?:联网搜索|联网|上网|网络搜索|网页搜索|搜索网页|搜索)(?:了|查询|查找)?" + end),
  /^(?:please )?(?:do not|don't|no longer|stop|never|avoid)(?: using| use| searching| search| browsing| browse| accessing| access)?(?: the)? (?:web|internet|online)(?: search(?:es|ing)?)?(?: any ?more)?[.!,;\n]?$/i,
  /^(?:please )?no (?:more )?(?:web|internet|online)(?: search(?:es)?| access)?[.!,;\n]?$/i,
]
const clauses = (text: string) => text.split(/(?<=[，,。；;！!？?\n]|\.\s)/).map(s => s.trim()).filter(Boolean)
const says = (text: string, patterns: RegExp[]) => clauses(text).some(c => patterns.some(p => p.test(c)))
export const liftNote = "用户撤销了按补充内容识别的限定，可以按原来的资料范围和工具继续。"

export class Interaction {
  private readonly state: TaskState
  private readonly input: TaskInput
  private readonly signal: AbortSignal
  private readonly scheduler: Scheduler
  private readonly changed: () => void
  private decision?: (outcome: Outcome) => void
  private barrier?: { promise: Promise<void>; release(): void }
  private inbox: string[] = []
  private readonly renew = new Set<string>()
  private readonly abort = () => {
    this.barrier?.release()
    this.decision?.(invalid("调用已取消。"))
    this.decision = undefined
    this.state.question = undefined
  }

  constructor(input: TaskInput, state: TaskState, scheduler: Scheduler, signal: AbortSignal, changed: () => void) {
    this.input = input
    this.state = state
    this.signal = signal
    this.changed = changed
    this.scheduler = scheduler
    if (input.recovery) for (const event of state.events) {
      if (event.kind === "question" && event.scope && event.scope !== "question") this.renew.add(event.scope)
    }
    signal.addEventListener("abort", this.abort, { once: true })
  }

  dispose() {
    this.signal.removeEventListener("abort", this.abort)
    this.abort()
  }

  pause() {
    if (this.barrier || this.state.ended || this.signal.aborted || this.state.question) return
    let release!: () => void
    const promise = new Promise<void>(resolve => { release = resolve })
    this.barrier = { promise, release }
    this.state.phase = "paused"
    this.changed()
  }

  resume() {
    if (!this.barrier || this.state.ended || this.signal.aborted) return
    this.barrier.release()
    this.barrier = undefined
    this.state.phase = "running"
    this.changed()
  }

  async ready() {
    while (this.barrier && !this.signal.aborted) await this.barrier.promise
    this.signal.throwIfAborted()
  }

  // 识别出的限定另记在 limits 中，可以撤销。确认卡上的明确拒绝优先，不随撤销解除。
  private deny(scope: string, inferred = false) {
    const limits = this.state.limits ?? []
    if (!this.state.denied.includes(scope)) {
      this.state.denied.push(scope)
      if (inferred) this.state.limits = [...limits, scope]
    } else if (!inferred && limits.includes(scope)) this.state.limits = limits.filter(s => s !== scope)
    if (scope === "delegate" || scope === "operation") this.scheduler.closeAll()
  }

  allowed(name: string) {
    const denied = [...this.state.denied, ...this.renew]
    if (denied.includes("operation") && !["update_plan", "wait_agent", "close_agent", "request_user_input"].includes(name)) return false
    if (imageTools.includes(name) && this.state.uncertain?.some(item => imageTools.includes(item))) return false
    if (this.state.uncertain?.includes(name) && ["web_run", "write_file", "propose_change", "run_code"].includes(name)) return false
    if (name === "web_run") return !denied.includes("web_search")
    if (imageTools.includes(name)) return !denied.includes("image_generation")
    if (name === "spawn_agent" || name === "send_input") return !denied.includes("delegate")
    if (name === "propose_change") return !denied.includes("write_file") && !denied.includes(name)
    return !denied.includes(name)
  }

  private applyLimits(text: string) {
    if (says(text, noImage)) this.deny("image_generation", true)
    if (says(text, attachmentsOnly)) {
      this.deny("project", true)
      const count = this.input.messages.at(-1)?.attachments?.length ?? 0
      for (const agent of this.state.agents) {
        if (agent.sourceIds.some(id => Number(id.slice(1)) > count) || agent.sources.length ||
            agent.calls.some(c => c.name === "web_run")) this.scheduler.close(agent.id)
      }
    }
    if (this.state.denied.includes("project") || says(text, noWeb)) this.deny("web_search", true)
  }

  lift() {
    const limits = this.state.limits
    if (!limits?.length || this.signal.aborted || this.state.ended || this.state.finalRound) return false
    this.state.denied = this.state.denied.filter(s => !limits.includes(s))
    this.state.limits = []
    if (limits.includes("project")) this.state.restrictedFrom = undefined
    this.inbox.push(liftNote)
    this.scheduler.broadcast(liftNote)
    this.state.events.push({ kind: "lift", at: Date.now(), text: liftNote })
    this.changed()
    return true
  }

  supplement(value: string, quote?: QuoteInfo) {
    const body = value.trim()
    const text = clean(quotedText(body, quote), this.input.session)
    if (!body || text.length > 4000 || this.signal.aborted || this.state.ended || this.state.finalRound) return false
    this.applyLimits(body)
    this.inbox.push(text)
    this.scheduler.broadcast(text)
    this.state.events.push({ kind: "supplement", at: Date.now(), text })
    this.changed()
    return true
  }

  get pending() { return this.inbox.length > 0 }
  instructions() { return this.inbox.splice(0) }

  async ask(args: Values, call: Invocation, allowed: string[]) {
    const { question, options = [], scope = "operation" } = args
    if (this.decision || typeof question !== "string" || !question.trim() || question.length > 2000 ||
        typeof scope !== "string" || !allowed.includes(scope) ||
        !Array.isArray(options) || options.length > 8 ||
        !options.every(item => typeof item === "string" && !!item.trim() && item.length <= 300)) return invalid()
    this.signal.throwIfAborted()
    this.state.question = { id: call.id, question, options, scope }
    this.state.phase = "input"
    this.state.events.push({ kind: "question", scope, at: Date.now(), text: question, callId: call.id })
    const waiting = new Promise<Outcome>(resolve => { this.decision = resolve })
    this.changed()
    return waiting
  }

  answer(id: string, approved: boolean, value = "") {
    const question = this.state.question
    if (!this.decision || !question || id !== question.id || this.signal.aborted || this.state.ended) return false
    const text = clean(value.trim(), this.input.session)
    if (text.length > 4000 || approved && !text && question.scope === "question") return false
    const settle = this.decision
    this.decision = undefined
    this.state.question = undefined
    this.state.phase = "running"
    if (!approved && question.scope !== "question") this.deny(question.scope)
    if (approved) this.renew.delete(question.scope)
    if (text) this.applyLimits(text)
    const reply = approved ? text || "已确认。" : "用户已拒绝，禁止执行该操作。" + text
    this.state.events.push({ kind: "answer", scope: question.scope, at: Date.now(), callId: id, text: reply })
    settle(approved ? success(reply) : invalid(reply))
    this.changed()
    return true
  }
}
