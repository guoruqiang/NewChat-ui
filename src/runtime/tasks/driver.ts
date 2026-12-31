import { imageTools } from "@/lib/image-data"
import { ApiError, type ChatDelta, type ChatRequest, type Session } from "@/lib/types"
import { replayCall, type FunctionCall, type Result, type TaskDriver, type ToolRun } from "@/lib/api/tools"
import { invalid, parse, type Outcome, type Values } from "./plan"
import { signatureOf } from "./recovery"
import { budgetError, clean, limits, publicSource, type Invocation, type TaskState } from "./state"
import { anySignal } from "@/lib/compat"

type Declaration = { name: string; description: string; parameters: object }
type Hooks = {
  declarations: Declaration[]
  invoke(name: string, args: Values, call: Invocation): Promise<Outcome>
  check(): Promise<void>
  report(delta: ChatDelta): void
  changed(call?: Invocation): void
  openRound(input: object[], priorScope?: ReadonlySet<string>): void
  /** 历史过长时原地换成摘要。 */
  compact?(input: object[]): Promise<void>
  review(): Promise<boolean>
  instructions(): string[]
  allowed(name: string, priorScope?: ReadonlySet<string>): boolean
}

const size = (value: string) => new TextEncoder().encode(value).byteLength

// 各智能体独立维护轮次、调用编号、搜索权限和超时，只共用主任务的总预算。
export class Driver implements TaskDriver {
  readonly rounds: number
  final = false
  private readonly timeout = new AbortController()
  readonly signal: AbortSignal
  private timer?: ReturnType<typeof setTimeout>
  private streamed = 0
  private inFlight = false
  private held = false
  private offered = new Set<string>()
  private priorScope?: Set<string>
  private seen = new Map<string, { name: string; raw?: string | null; output?: string }>()
  private readonly state: TaskState
  private readonly session: Session
  private readonly hooks: Hooks
  private readonly chat: boolean
  private readonly calls: Invocation[]
  private readonly child: boolean

  constructor(state: TaskState, session: Session, options: ChatRequest, hooks: Hooks, childCalls?: Invocation[]) {
    this.state = state
    this.session = session
    this.chat = options.protocol === "chat"
    this.hooks = hooks
    this.child = childCalls !== undefined
    this.calls = childCalls ?? state.calls
    this.rounds = this.child ? limits.childRounds : Math.max(1, limits.mainRounds - state.events.filter(e => e.kind === "request").length)
    this.signal = anySignal([options.signal, this.timeout.signal])
  }

  // 自带搜索在渠道完成，首轮即使没有函数结果也要继续到章节计划。
  get research() { return !this.child && this.state.preset === "research" }
  review() {
    this.stopTimer()
    return this.hooks.review()
  }
  // 用量入账前停止网络计时，异常退出时仍需用 inFlight 提醒用户确认模型请求。
  clearIdleTimer() {
    clearTimeout(this.timer)
  }
  stopTimer() {
    this.clearIdleTimer()
    if (this.inFlight) {
      this.inFlight = false
      this.state.inFlight--
      if (this.state.phase === "paused") this.hooks.changed()
    }
  }
  hold() {
    this.held = true
    this.clearIdleTimer()
  }
  received = (bytes: number) => {
    this.streamed += bytes
    if (this.streamed > limits.streamBytes) throw budgetError()
    this.clearIdleTimer()
    if (!this.inFlight) {
      this.state.inFlight++
      this.inFlight = true
    }
    if (this.held) return
    this.timer = setTimeout(() => this.timeout.abort(new ApiError("network", "请求长时间没有数据，已中断。")), limits.idleMs)
  }
  count(value: string) {
    this.state.outputBytes += size(value)
    if (this.state.outputBytes > limits.outputBytes) throw budgetError()
  }

  // 补充或答复可能在同一批调用之间缩小范围。撤销后再次限定时重新划界。
  private updateScope() {
    if (this.child) return
    if (!this.state.denied.includes("project")) this.priorScope = undefined
    else if (!this.priorScope || this.state.restrictedFrom === undefined) {
      // 限定后只能改动分界后追加的成果。旧检查点没有分界时，不恢复既有授权。
      this.state.restrictedFrom ??= this.state.artifacts?.length ?? 0
      this.priorScope = new Set(this.calls.map(c => c.id))
    }
  }

  async before(round: number, input: object[], tools: ToolRun) {
    this.stopTimer()
    this.held = false
    await this.hooks.check()
    this.signal.throwIfAborted()
    const state = this.state
    // 为主智能体保留最后一次汇总请求。
    const allowed = limits.requests - (this.child ? 1 : 0)
    if (state.requests >= allowed) throw budgetError()
    state.requests++
    this.final = round >= this.rounds || state.requests >= allowed ||
      state.outputBytes > limits.outputBytes * 0.9 || Date.now() - state.started > limits.taskMs * 0.95
    if (this.final) {
      await this.review()
      this.signal.throwIfAborted()
    }
    if (!this.child) this.state.finalRound = this.final
    this.updateScope()
    this.hooks.openRound(input, this.priorScope)
    await this.hooks.compact?.(input)
    this.signal.throwIfAborted()
    const additions = this.hooks.instructions()
    tools.blockSearch(!this.hooks.allowed("web_run"))
    if (this.final) additions.push("已接近任务上限。停止工具调用，汇总已核实的结果，逐项说明未完成内容。")
    for (const content of additions) input.push({ role: "user", content })
    this.offered.clear()
    this.received(0)
    if (this.final) return {}
    const base: { tools?: object[]; tool_choice?: unknown } = tools.parameters(1)
    const declarations = (base.tools ?? []).filter(tool => {
      const def = ("function" in tool ? tool.function : tool) as { name?: string }
      return !def.name || this.hooks.allowed(def.name)
    })
    for (const tool of declarations) {
      const def = ("function" in tool ? tool.function : tool) as { name?: string }
      if (def.name) this.offered.add(def.name)
    }
    // 已指定本次必用工具时先执行原来的强制选择，满足后再开放任务工具。
    if (!base.tool_choice) for (const item of this.hooks.declarations) {
      if (!this.hooks.allowed(item.name)) continue
      this.offered.add(item.name)
      declarations.push(this.chat ? { type: "function", function: item } : { type: "function", ...item })
    }
    if (!declarations.length) return {}
    return { ...base, tools: declarations, ...(this.chat ? {} : { include: ["reasoning.encrypted_content"] }) }
  }

  hostedSearch(id: string, source: NonNullable<ChatDelta["source"]>) {
    if (!this.hooks.allowed("web_run") || !/^[\w.-]{1,240}$/.test(id) || id !== clean(id, this.session)) return false
    const link = publicSource(source, this.session)
    if (!link || this.calls.some(c => c.id === id || c.name === "web_run" && c.output === link.url)) return false
    const now = Date.now()
    const stepId = this.state.steps.find(s => s.phase === "running")?.id
    const call: Invocation = { id, name: "web_run", phase: "completed", stepId, started: now, ended: now, output: link.url }
    this.count(link.url)
    this.calls.push(call)
    this.hooks.changed(call)
    return !this.state.steps.length || this.state.steps.some(step => step.phase !== "completed")
  }

  async execute(batch: FunctionCall[], tools: ToolRun) {
    this.stopTimer()
    this.held = false
    if (this.final || batch.length > limits.callsPerRound) throw budgetError()
    // 整批预检。跨工具或参数不一致的编号冲突在触发任何副作用之前停止。
    const calls = batch.map(original => {
      const call = replayCall(original)
      const { name, call_id: id, arguments: raw } = call
      if (!id?.trim() || id.length > 240 || id !== clean(id, this.session)) throw new ApiError("server", "工具调用编号缺失。")
      if (!name || "namespace" in call && call.namespace || !this.offered.has(name)) {
        throw new ApiError("server", "模型请求了未启用的工具，已停止。")
      }
      this.count(raw ?? "")
      const prior = this.seen.get(id)
      if (prior && (prior.name !== name || prior.raw !== raw)) {
        throw new ApiError("server", "不同工具使用了同一调用编号，已停止。")
      }
      const entry = prior ?? { name, raw }
      this.seen.set(id, entry)
      return { original, id, name, entry }
    })
    const signed = await Promise.all(calls.map(async item => ({
      ...item, signature: await signatureOf(item.name, item.original.arguments),
    })))
    const results: Result[] = []
    for (const { original, id, name, entry, signature } of signed) {
      await this.hooks.check()
      this.signal.throwIfAborted()
      // 同一编号仍不重复执行，但缩小授权前的旧结果不得重新带入后续请求。
      this.updateScope()
      if (this.priorScope?.has(id)) {
        results.push({ call_id: id, output: JSON.stringify({ call_id: id, ...invalid("资料范围已变化，请按当前范围重新核对。") }) })
        continue
      }
      const allowed = this.hooks.allowed(name, this.priorScope)
      const cached = this.calls.find(c => c.id === id)
      if (!allowed && cached) {
        results.push({ call_id: id, output: JSON.stringify({ call_id: id, ...invalid("用户已禁止该操作，未执行。") }) })
        continue
      }
      if (entry.output === undefined) {
        // 研究可跨轮分派不同章节，由计划用唯一的成功调用号绑定各章。
        const stepId = this.research && name === "spawn_agent" ? undefined : this.state.steps.find(step => step.phase === "running")?.id
        if (cached) {
          if (cached.signature !== signature || cached.phase !== "completed" || name === "request_user_input") {
            throw new ApiError("server", "不同工具使用了同一调用编号，已停止。")
          }
          entry.output = JSON.stringify({ call_id: id, ok: true, output: cached.output })
          results.push({ call_id: id, output: entry.output })
          continue
        }
        const call: Invocation = { id, name, signature, stepId, phase: "running", started: Date.now() }
        // 参数由限定后的模型重新写出，且生图结果只有图片编号，不含已撤回的资料，可以复用，避免重复计费。
        const drawn = imageTools.includes(name)
        const reused = allowed && this.state.resumedFrom && this.calls.find(c => c.signature === signature && (drawn || !this.priorScope?.has(c.id)) &&
          c.phase === "completed" && ["web_run", ...imageTools, "calculate", "count_text", "write_file", "propose_change", "run_code"].includes(name))
        if (reused) call.reusedFrom = reused.id
        this.calls.push(call)
        this.hooks.changed(call)
        // 运行前由执行器检查原文，不能把密钥替换成占位符后执行另一段程序。
        const args = typeof original.arguments === "string"
          ? parse(original.arguments, name === "run_code" ? undefined : text => clean(text, this.session)) : undefined
        const custom = this.hooks.declarations.some(t => t.name === name)
        const outcome = !allowed ? invalid("用户已禁止该操作，未执行。") : reused ? { ok: true, output: reused.output! } : !args ? invalid() : custom
          ? await this.hooks.invoke(name, args, call)
          : await this.builtin(original, tools, id)
        this.signal.throwIfAborted()
        call.ended = Date.now()
        call.phase = outcome.ok ? "completed" : "failed"
        // 运行器已分别限制两路输出。再按字符裁切会破坏 JSON 和退出状态。
        const output = clean(outcome.output, this.session)
        call.output = name === "run_code" ? output : output.slice(0, 32_000)
        entry.output = JSON.stringify({ call_id: id, ok: outcome.ok, output: call.output })
        this.hooks.changed(call)
      }
      results.push({ call_id: id, output: entry.output })
    }
    return results
  }

  private async builtin(original: FunctionCall, tools: ToolRun, id: string): Promise<Outcome> {
    const name = replayCall(original).name
    const generator = tools.execute([original], 1)
    const received = () => {
      this.received(0)
      // 图像接口有自己的十分钟超时，等待期间不会产生对话流数据。
      if (name && imageTools.includes(name)) this.clearIdleTimer()
    }
    received()
    try {
      while (true) {
        const result = await generator.next()
        this.signal.throwIfAborted()
        if (result.done) return { output: result.value[0].output, ok: tools.succeeded(id) }
        received()
        if (name !== "calculate" && name !== "count_text") this.hooks.report(result.value)
      }
    } finally {
      this.stopTimer()
    }
  }
}
