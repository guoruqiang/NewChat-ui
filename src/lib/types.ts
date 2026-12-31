export interface OAuthProfile {
  sub: string
  preferred_username?: string
  name?: string
  email?: string
}

export interface Session {
  apiBase: string
  apiKey: string
  accountId: string
  /** OAuth 的模型目录和选择按密钥隔离，对话按账号隔离。 */
  keyId?: string
  profile?: OAuthProfile
}

export interface AuthStore {
  getSession(): Session | null
  bootstrap(hash?: string): Promise<Session | null>
  signOut(options?: { clearLocalData?: boolean }): Promise<void>
  redirectToLogin(draft?: string): void
  takeDraft(): string | null
  subscribe(listener: () => void): () => void
}

export type ApiErrorKind = "auth" | "quota" | "model" | "rate" | "network" | "server" | "context"

export class ApiError extends Error {
  kind: ApiErrorKind
  status?: number
  serverMessage?: string

  constructor(kind: ApiErrorKind, message: string, status?: number, serverMessage?: string) {
    super(message)
    this.kind = kind
    this.status = status
    this.serverMessage = serverMessage
  }
}

export class VisionRequiredError extends ApiError {
  constructor() { super("model", "对话中包含图片，请切换到支持图片的模型。") }
}

export interface ModelInfo {
  id: string
  label: string
  vendor: string
  vision: boolean
  reasoning?: boolean
  reasoningEfforts?: readonly string[]
  sendTemperature?: boolean
  contextLimit?: number
  web?: boolean
  tools?: boolean
  images?: boolean
  pdf?: boolean
}

export type ChatTool = "web_search" | "image_generation" | "local"

export type WireFile = { type: "file"; file: { filename: string; file_data: string }; fallback: string }

// 协议层显式选择支持文件的内容类型，旧调用只会得到文字或图片。
export type WireContent<WithFiles extends boolean = false> =
  | string
  | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
    | (WithFiles extends true ? WireFile : never)>

export interface WireMessage {
  role: "system" | "user" | "assistant"
  content: WireContent
  /** 官方压缩的结果，此时 content 为空。kept 是它前面紧挨着的用户原话条数，original 是被代替的原文。 */
  compaction?: import("./api/compaction").Compaction & { kept: number; original(): WireMessage[] }
}

export type TaskMode = "work" | "code"

export type Preset = "research" | "image"
export type ImageFormat = "png" | "jpeg" | "webp" | "svg" | "gif"
/** 用户在面板里选定的值。没有的字段表示自动。 */
export type ImageOptions = {
  format?: ImageFormat; ratio?: string; resolution?: string; quality?: string; count?: number; frameCount?: number; frameDuration?: number
}
export type ImageRegion = { x: number; y: number; width: number; height: number }
/** 随图片保存，供改图、重新生成和重试使用。refs 是本分支的图片编号。 */
export type ImageMeta = {
  prompt: string; model: string; format?: ImageFormat; size?: string; quality?: string; background?: string; refs?: string[]
  frameCount?: number; frameDuration?: number; job?: string; region?: ImageRegion
}

export type ImageTask = Omit<ImageMeta, "model"> & {
  model?: string
  images?: string[]
  mask?: Blob
  originalId?: string
  callId?: string
  index?: number
  batchSize?: number
  count?: number
}

export type ImageBudget = { requests: number; images: number; created: number }

export interface ChatRequest {
  /** 仅任务运行传入，不参与协议序列化。 */
  task?: import("./api/tools").TaskDriver
  model: string
  messages: WireMessage[]
  temperature?: number
  /** 新请求都用 Responses。旧版用聊天补全接口开始的回答和任务仍按原接口接着做完。 */
  protocol?: "responses" | "chat"
  effort?: string
  tool?: ChatTool
  signal: AbortSignal
  enabledTools?: readonly ("web_search" | "calculate" | "count_text" | "image_generation")[]
  requiredTools?: readonly ChatTool[]
  threadId?: string
  searchId?: string
  searchInput?: readonly { role: "user" | "assistant"; text: string }[]
  imageModel?: string
  imageTask?: ImageTask
  imageOptions?: ImageOptions
  imageAgent?: boolean
  imageBudget?: ImageBudget
  imageProgress?(callId: string, result?: { index: number; id: string }): void
  allowImage?(): boolean
  attachmentsOnly?(): boolean
  viewImages?: boolean
  imageTarget?: string
  imagePreview?: boolean
  imageMessageId?: string
  /** 回答写进哪条消息。有后端时凭它在关闭页面后取回。 */
  reply?: {
    parentId: string; messageId: string
    /** 工作模式的子任务编号。 */
    agentId?: string
    custom?: Record<string, unknown>
    /** 每轮提交前调用。普通聊天返回已累计的内容，工作模式等检查点写完。 */
    prepare?(): Promise<import("@/runtime/reply-content").SavedReply | void>
    /** 后端已接收，此后关闭页面也会继续生成。 */
    accepted?(): void
  }
  imageTotal?: number
  editableImages?: readonly { id?: string; imageId?: string; current?: boolean; image: string; role: "user" | "assistant" }[]
  /** 渠道没有独立搜索接口时，直接用对话接口自带的搜索。 */
  builtinSearch?: boolean
  /** 只压缩历史，不回答。input 是工作任务的原始记录，代替 messages。 */
  compact?: { input?: object[] }
  /** 本次提问发现独立搜索接口不可用，通知界面记住。 */
  onSearchMode?: (mode: "builtin") => void
}

export interface ChatDelta {
  usage?: { input: number; output: number; reasoning: number }
  text?: string
  reasoning?: string
  image?: string
  imageMeta?: ImageMeta
  source?: { url: string; title: string }
  activity?: string
  searching?: string
  drawing?: boolean
  previewUrl?: string
  compaction?: import("./api/compaction").Compaction
}

export interface Balance {
  account?: number
  token?: number | "unlimited"
}

export interface ApiClient {
  listModels(): Promise<ModelInfo[]>
  streamChat(request: ChatRequest): AsyncGenerator<ChatDelta, void>
  getBalance(): Promise<Balance | null>
}

export interface ChatSettings {
  assistantId?: string
  systemPrompt?: string
  temperature?: number
  contextCount?: number
}
