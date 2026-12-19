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

// HTTP 错误和流内错误共用 New API 的错误格式。
export function apiError(payload: unknown, status?: number): ApiError {
  const detail = typeof payload === "object" && payload !== null && "error" in payload
    ? payload.error
    : payload;
  const error = typeof detail === "object" && detail !== null ? detail : {};
  const code = "code" in error ? error.code : undefined;

  if (status === 401) return new ApiError("auth", "登录已失效，请重新登录。", status);
  if (code === "insufficient_user_quota" || code === "pre_consume_token_quota_failed") {
    return new ApiError("quota", "余额不足，请前往控制台充值。", status);
  }
  if (status === 403 || code === "model_not_found") {
    return new ApiError("model", "当前模型不可用，请切换模型后重试。", status);
  }
  if (status === 429) return new ApiError("rate", "请求过于频繁，请稍后再试。", status);

  const message = "message" in error ? error.message : detail;
  return new ApiError(
    "server",
    // 某些上游把请求中的令牌带回错误信息。避免写入消息和历史记录。
    typeof message === "string" && message.trim()
      ? message.replace(/sk-[\x21-\x7e]+/g, "[已隐藏]")
      : "服务暂时不可用，请稍后重试。",
    status,
  );
}

export async function responseError(response: Response): Promise<ApiError> {
  // 网关可能返回 HTML 或空响应，此时仍按状态码处理。
  const payload: unknown = await response.json().catch((error: unknown) => {
    if (isAbortError(error)) throw error;
    return null;
  });
  return apiError(payload, response.status);
}
