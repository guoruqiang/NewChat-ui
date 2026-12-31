import { ApiError } from "@/lib/types";

export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "name" in error && error.name === "AbortError";
}

export function networkError(error: unknown, status?: number): ApiError {
  if (isAbortError(error)) throw error;
  if (error instanceof ApiError) return error;
  return new ApiError("network", "网络连接中断，请检查网络后重试。", status);
}

// 协议缺少结束信号时维持原错误分类，任务层据此区分断流和上游明确拒绝。
export class IncompleteResponse extends ApiError {}

// 后端已没有这个编号。说明里提到可能已计费，界面要照原文显示，不换成一般的断网提示。
export class LostReply extends ApiError {
  constructor(message = "无法取回回答，渠道可能已计费。") { super("network", message); }
}

// 搜索记录已显示完整断线详情，仍保留原分类与状态，供界面提供重试操作。
export class ReportedNetworkError extends ApiError {
  constructor(error: ApiError) {
    super(error.kind, error.message, error.status, error.serverMessage);
  }
}

export function redactApiKey(message: string) {
  return message.replace(/sk-[\x21-\x7e]+/gi, "[已隐藏]");
}

export function serverDetail({ status, serverMessage }: ApiError) {
  return [status && "HTTP " + status, serverMessage && redactApiKey(serverMessage)].filter(Boolean).join(" ");
}

// 只认各接口固定的英文说明：OpenAI 的 Responses 和对话补全、New API 的内容审核。
const contextMessage = /Your input exceeds the context window of this model\.|This model's maximum context length is \d|The request is too long for content moderation/;
function limitKind(code: string, message?: string) {
  if (code === "insufficient_user_quota" || code === "pre_consume_token_quota_failed") return "quota";
  if (code === "context_length_exceeded" || message && contextMessage.test(message)) return "context";
}

// 保留 <temperature> 等参数占位符。网页标签、闭合标签和包含属性的标签不能作为错误说明。
const html = /<(?:!|\/|(?:html|head|body|title|script|style|h[1-6]|p|div|table|img|a|iframe|br|span|pre)\b|[a-z][\w-]*\s+[^>]*>)/i;

function errorFields(payload: unknown, keepMetadata = false) {
  const outer = typeof payload === "object" && payload !== null ? payload : {};
  const detail = "error" in outer ? outer.error : undefined;
  const inner = typeof detail === "object" && detail !== null ? detail : {};
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const code = (value: unknown) => keepMetadata && value === 200 ? "200" : text(value);
  return {
    errorCode: code("code" in inner && inner.code),
    errorMessage: text("message" in inner ? inner.message : detail),
    code: code("code" in outer && outer.code),
    message: text("message" in outer ? outer.message : payload),
  };
}

// 逐项优先采用显式 error 中的字段，缺失时再读取平铺字段。各层按传入顺序补全。
export function apiError(payload: unknown, status?: number, ...fallback: unknown[]): ApiError {
  const fields = [payload, ...fallback].map(part => errorFields(part));
  const first = (key: keyof ReturnType<typeof errorFields>) => fields.find(value => value[key])?.[key] ?? "";
  const code = first("errorCode") || first("code");
  const message = first("errorMessage") || first("message");
  // 保留服务端说明供工具失败提示使用，和分类文案共用同一份脱敏后的内容。
  const serverMessage = message && !html.test(message)
    ? redactApiKey(message)
    : /^[\w.-]{1,128}$/.test(code) ? redactApiKey(code) : undefined;

  if (status === 401) return new ApiError("auth", "登录已失效，请重新登录。", status, serverMessage);
  const limit = limitKind(code, serverMessage);
  if (limit === "quota") {
    return new ApiError("quota", "余额不足，请前往控制台充值。", status, serverMessage);
  }
  // P5 的 response.failed 位于 HTTP 200 流中。413 兼容网关直接拒绝过大请求的情况。
  if (limit === "context" || status === 413) {
    return new ApiError("context", "请求内容过长，超出了模型的上下文或服务的请求大小限制。", status, serverMessage);
  }
  if (status === 403 || code === "model_not_found") {
    return new ApiError("model", "当前模型不可用，请切换模型后重试。", status, serverMessage);
  }
  if (status === 429) return new ApiError("rate", "请求过于频繁，请稍后再试。", status, serverMessage);

  return new ApiError("server", serverMessage ?? "服务暂时不可用，请稍后重试。", status, serverMessage);
}

export async function responseError(response: Response): Promise<ApiError> {
  const text = await response.text().catch((error: unknown) => {
    // 401 的响应头已经确认登录失效，即使用户在读取说明前停止，也要清除本次会话。
    if (isAbortError(error) && response.status !== 401) throw error;
    return "";
  });
  try {
    return apiError(JSON.parse(text), response.status);
  } catch {
    // 网关也可能直接返回一行文字。不要把 HTML、损坏的 JSON 或解析器的异常原文交给用户和模型。
    const plain = !/html|json/i.test(response.headers.get("content-type") ?? "") &&
      !/^\s*(?:[{"]|\[(?![\p{L}\p{N}_.-]+\][\s:：]))/u.test(text);
    return apiError(plain ? text : null, response.status);
  }
}

export async function readJson(response: Response) {
  if (!response.ok) throw await responseError(response);
  return response.json().catch((error: unknown) => {
    // JSON 解析异常可能包含响应原文，不能直接展示或作为函数结果回传。
    if (error instanceof SyntaxError) throw new ApiError("server", "无法解析服务返回的数据。", response.status);
    throw networkError(error, response.status);
  });
}

export type FailureFields = { error?: unknown; success?: boolean; status?: string; code?: string; message?: string };

export function isFailure(value?: FailureFields) {
  return !!value?.error || value?.success === false || value?.status === "failed";
}

// 已明确取消或未完成的调用不能执行。in_progress 仍需等待后续分片。
export function isCallFailure(value?: Pick<FailureFields, "error" | "status" | "success">) {
  return isFailure(value) || value?.status === "incomplete" || value?.status === "cancelled" || value?.status === "canceled";
}

const metadataCode = /^(?:info|ok|200|success)$/i;
const successMessage = /^(?:ok|success|成功)[。.!！]?$/i;

// 已拒绝的响应或工具中，嵌套 error 排在平铺字段前面。数字 200 和字符串 "200" 都作为元数据。
function rejectionFields(parts: unknown[]) {
  const fields = parts.filter(part => part && typeof part === "object" &&
    ("code" in part || "error" in part || "message" in part && typeof part.message === "string")).map(part => errorFields(part, true));
  if (!fields.length) return [];
  const nested = fields.map(({ errorCode, errorMessage, code }) => ({ code: errorCode, message: errorMessage, outerCode: code }));
  return [...nested, ...fields];
}

// 先保留与限额码对应的原文，再用其他说明补缺。元数据代码也可能带有唯一的拒绝原因。
function rejectionMessage(all: ReturnType<typeof rejectionFields>, limit?: string) {
  const hasDetail = (message: string) => message &&
    !successMessage.test(message) && !/^(?:计费用量|用量|usage)[。.!！]?$/i.test(message);
  const details = all.filter(field => hasDetail(field.message));
  if (limit) {
    // 同一对象的 error 只给说明时，沿用其外层限额码，仍优先于该对象的普通 message。
    const matching = details.find(field => field.code === limit ||
      !field.code && "outerCode" in field && field.outerCode === limit);
    if (matching) return matching.message;
  }
  // 同一对象的 error.message 优先于概述。跨对象比较时才把元数据说明放在最后。
  const reasons = details.filter(field => !("errorMessage" in field && hasDetail(field.errorMessage)));
  return (reasons.find(field => !metadataCode.test(field.code)) ?? reasons[0])?.message;
}

export function toolError(status: number, primary: unknown, ...fallback: unknown[]) {
  const all = rejectionFields([primary, ...fallback]);
  const code = all.find(field => field.code && !metadataCode.test(field.code))?.code;
  return apiError({ code, message: rejectionMessage(all) }, status);
}

// 即使同帧还有可用的调用，也不能执行已被明确拒绝的请求。只看协议字段，不扫描回答和参数。
export function limitError(status: number, parts: unknown[]) {
  const all = rejectionFields(parts);
  const limit = all.find(field => limitKind(field.code, field.message));
  if (!limit) return;
  // 单凭 P5 原句识别的拒绝，不能再把原句当成附带的成功或用量说明排除。
  if (!limitKind(limit.code)) return apiError(limit, status);
  return apiError({ code: limit.code, message: rejectionMessage(all, limit.code) }, status);
}

// code 和 message 也可能出现在成功结果或用量帧中。仅在缺少有效结果时采用这份说明。
export function emptyResultError(status: number, ...parts: unknown[]) {
  // 成功标记可能与另一层的拒绝同时出现。逐项排除它们，避免把限额错误覆盖为“成功”。
  const fields = parts.filter(part => part && typeof part === "object").map(part => errorFields(part)).map(({ code, message }) => ({
    code: /^(?:ok|200|success)$/i.test(code) ? "" : code,
    message: successMessage.test(message) ? "" : message,
  })).filter(field => field.code || field.message);
  if (!fields.length) return;
  // 已识别的拒绝及其说明优先于其他层的未知代码，避免在额度不足时恢复旧调用。
  const primary = fields.find(field => limitKind(field.code, field.message)) ?? fields[0];
  const error = apiError(primary, status, ...fields.filter(field => field !== primary));
  if (error.serverMessage) return error;
}

export async function readToolPayload(response: Response, tool: "search" | "image" = "search") {
  const payload = await readJson(response);
  const first = tool === "image" && Array.isArray(payload?.data) ? payload.data[0] : undefined;
  // 工具接口也可能在限额说明旁附带旧结果。先检查响应和当前图片项，再读取正文或下载地址。
  const denied = limitError(response.status, [payload, first]);
  if (denied) throw denied;
  if (isCallFailure(payload)) throw toolError(response.status, payload, first);
  if (isCallFailure(first)) throw toolError(response.status, first, payload);
  return payload;
}
