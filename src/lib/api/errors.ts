import { ApiError } from "@/lib/types";

export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "name" in error && error.name === "AbortError";
}

export function networkError(error: unknown): ApiError {
  if (isAbortError(error)) throw error;
  if (error instanceof ApiError) return error;
  return new ApiError("network", "网络连接中断，请检查网络后重试。");
}

export function redactApiKey(message: string) {
  return message.replace(/sk-[\x21-\x7e]+/gi, "[已隐藏]");
}

// HTTP 错误和流内错误共用 New API 的错误格式。
export function apiError(payload: unknown, status?: number): ApiError {
  const detail = typeof payload === "object" && payload !== null && "error" in payload
    ? payload.error
    : payload;
  const error = typeof detail === "object" && detail !== null ? detail : {};
  const code = "code" in error ? error.code : undefined;
  const message = "message" in error ? error.message : detail;
  // 保留服务端说明供工具失败提示使用，和分类文案共用同一份脱敏后的内容。
  const serverMessage = typeof message === "string" && message.trim()
    ? redactApiKey(message)
    : undefined;

  if (status === 401) return new ApiError("auth", "登录已失效，请重新登录。", status, serverMessage);
  if (code === "insufficient_user_quota" || code === "pre_consume_token_quota_failed") {
    return new ApiError("quota", "余额不足，请前往控制台充值。", status, serverMessage);
  }
  if (status === 403 || code === "model_not_found") {
    return new ApiError("model", "当前模型不可用，请切换模型后重试。", status, serverMessage);
  }
  if (status === 429) return new ApiError("rate", "请求过于频繁，请稍后再试。", status, serverMessage);

  return new ApiError("server", serverMessage ?? "服务暂时不可用，请稍后重试。", status, serverMessage);
}

export async function responseError(response: Response): Promise<ApiError> {
  // 网关可能返回 HTML 或空响应，此时仍按状态码处理。
  const payload: unknown = await response.json().catch((error: unknown) => {
    if (isAbortError(error)) throw error;
    return null;
  });
  return apiError(payload, response.status);
}

export async function readToolPayload(response: Response) {
  if (!response.ok) throw await responseError(response);
  const payload = await response.json().catch((error: unknown) => {
    // JSON 解析异常可能包含响应原文，不能直接展示或作为函数结果回传。
    if (error instanceof SyntaxError) throw new ApiError("server", "无法解析服务返回的数据。", response.status);
    throw networkError(error);
  });
  if (payload?.error) throw apiError(payload, response.status);
  return payload;
}
