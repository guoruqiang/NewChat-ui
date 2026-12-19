import { expect, test } from "vitest";
import { ApiError } from "@/lib/types";
import { isAbortError, networkError, responseError } from "./errors";

test.each([
  { status: 401, code: "model_not_found", kind: "auth" },
  { status: 403, code: "insufficient_user_quota", kind: "quota" },
  { status: 403, code: "pre_consume_token_quota_failed", kind: "quota" },
  { status: 403, code: "", kind: "model" },
  { status: 404, code: "model_not_found", kind: "model" },
  { status: 429, code: "", kind: "rate" },
  { status: 503, code: "other", kind: "server" },
])("将 HTTP $status、代码 $code 归为 $kind", async ({ status, code, kind }) => {
  const message = "暂时没有可用渠道";
  const response = new Response(JSON.stringify({ error: { code, message } }), { status });
  const error = await responseError(response);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ kind, status });
  if (kind === "server") expect(error.message).toBe(message);
});

test("非 JSON 错误响应也能识别登录失效", async () => {
  const response = new Response("<html>401</html>", { status: 401 });
  expect(await responseError(response)).toMatchObject({ kind: "auth", status: 401 });
});

test("网络连接失败归为 network，已有的接口错误保留原分类", () => {
  const error = networkError(new TypeError("Failed to fetch"));
  expect(error).toBeInstanceOf(ApiError);
  expect(error.kind).toBe("network");
  const quota = new ApiError("quota", "余额不足");
  expect(networkError(quota)).toBe(quota);
});

test("主动停止的 AbortError 原样交给调用方处理", () => {
  const abort = new DOMException("停止生成", "AbortError");
  expect(isAbortError(abort)).toBe(true);
  expect(() => networkError(abort)).toThrow(abort);
});
