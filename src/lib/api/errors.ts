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

const contextMessage = "Your input exceeds the context window of this model. Please adjust your input and try again.";
function limitKind(code: string, message?: string) {
  if (code === "insufficient_user_quota" || code === "pre_consume_token_quota_failed") return "quota";
  if (code === "context_length_exceeded" || message?.includes(contextMessage)) return "context";
}

// 保留 <temperature> 等参数占位符。网页标签、闭合标签和包含属性的标签不能作为错误说明。
const html = /<(?:!|\/|(?:html|head|body|title|script|style|h[1-6]|p|div|table|img|a|iframe|br|span|pre)\b|[a-z][\w-]*\s+[^>]*>)/i;

function errorFields(payload: unknown) {
  const outer = typeof payload === "object" && payload !== null ? payload : {};
  const detail = "error" in outer ? outer.error : undefined;
  const inner = typeof detail === "object" && detail !== null ? detail : {};
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  return {
    errorCode: text("code" in inner && inner.code),
    errorMessage: text("message" in inner ? inner.message : detail),
    code: text("code" in outer && outer.code),
    message: text("message" in outer ? outer.message : payload),
  };
}

// 逐项优先采用显式 error 中的字段，缺失时再读取平铺字段。各层按传入顺序补全。
export function apiError(payload: unknown, status?: number, ...fallback: unknown[]): ApiError {
  const fields = [payload, ...fallback].map(errorFields);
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

// 即使同帧还有可用的调用，也不能执行已被明确拒绝的请求。只看协议字段，不扫描回答和参数。
export function limitError(status: number, parts: unknown[]) {
  const fields = parts.filter(part => part && typeof part === "object" &&
    ("code" in part || "error" in part || "message" in part && typeof part.message === "string")).map(errorFields);
  if (!fields.length) return;
  const nested = fields.map(({ errorCode: code, errorMessage: message }) => ({ code, message }));
  const all = [...nested, ...fields];
  const limit = all.find(field => limitKind(field.code, field.message));
  if (!limit) return;
  // 单凭 P5 原句识别的拒绝，不能再把原句当成附带的成功或用量说明排除。
  if (!limitKind(limit.code)) return apiError(limit, status);
  // 优先对应限额的说明，显式 error 可与平铺错误码互补。保留另一层的服务端原因，排除用量和成功标记。
  const hasDetail = (field: { code: string; message: string }) => field.message && !/^(?:info|ok|200|success)$/i.test(field.code) &&
    !/^(?:ok|success|成功)[。.!！]?$/i.test(field.message);
  const explicit = nested.find(field => hasDetail(field) && (!field.code || field.code === limit.code));
  const detail = explicit ?? (hasDetail(limit) ? limit : undefined) ??
    all.find(field => !field.code && hasDetail(field)) ?? all.find(hasDetail);
  return apiError({ code: limit.code, message: detail?.message }, status);
}

// code 和 message 也可能出现在成功结果或用量帧中。仅在缺少有效结果时采用这份说明。
export function emptyResultError(status: number, ...parts: unknown[]) {
  // 成功标记可能与另一层的拒绝同时出现。逐项排除它们，避免把限额错误覆盖为“成功”。
  const fields = parts.filter(part => part && typeof part === "object").map(errorFields).map(({ code, message }) => ({
    code: /^(?:ok|200|success)$/i.test(code) ? "" : code,
    message: /^(?:ok|success|成功)[。.!！]?$/i.test(message) ? "" : message,
  })).filter(field => field.code || field.message);
  if (!fields.length) return;
  // 已识别的拒绝及其说明优先于其他层的未知代码，避免在额度不足时恢复旧调用。
  const primary = fields.find(field => limitKind(field.code, field.message)) ?? fields[0];
  const error = apiError(primary, status, ...fields.filter(field => field !== primary));
  if (error.serverMessage) return error;
}

export async function readToolPayload(response: Response, tool: "search" | "image" = "search") {
  const payload = await readJson(response);
  if (isCallFailure(payload)) {
    const first = tool === "image" && Array.isArray(payload?.data) ? payload.data[0] : undefined;
    throw apiError(payload, response.status, typeof first === "object" ? first : undefined);
  }
  return payload;
}
