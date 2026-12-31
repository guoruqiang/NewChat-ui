import { expect, test } from "vitest";
import { ApiError } from "@/lib/types";
import { apiError, isAbortError, limitError, networkError, readToolPayload, responseError } from "./errors";

test.each([
  { status: 401, code: "model_not_found", kind: "auth" },
  { status: 403, code: "insufficient_user_quota", kind: "quota" },
  { status: 403, code: "pre_consume_token_quota_failed", kind: "quota" },
  { status: 403, code: "", kind: "model" },
  { status: 404, code: "model_not_found", kind: "model" },
  { status: 429, code: "", kind: "rate" },
  { status: 413, code: "", kind: "context" },
  { status: 400, code: "context_length_exceeded", kind: "context" },
  { status: 503, code: "other", kind: "server" },
])("将 HTTP $status、代码 $code 归为 $kind", async ({ status, code, kind }) => {
  const message = "暂时没有可用渠道";
  const response = new Response(JSON.stringify({ error: { code, message } }), { status });
  const error = await responseError(response);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ kind, status });
  expect(error.serverMessage).toBe(message);
  if (kind === "server") expect(error.message).toBe(message);
});

test("P5 原文或错误码能识别上下文超限，普通消息和重复请求保护不误判", () => {
  const message = "Your input exceeds the context window of this model. Please adjust your input and try again.";
  expect(apiError({ error: { message } }, 200)).toMatchObject({ kind: "context", status: 200, serverMessage: message });
  expect(apiError({ code: "context_length_exceeded" }, 200).kind).toBe("context");
  expect(apiError({ code: "duplicate_request_blocked", message: "重复请求" }, 400).kind).toBe("server");
  expect(apiError({ error: { message: "unknown context" } }, 500).kind).toBe("server");
  for (const detail of ["The request is too long for content moderation (code: moderation.too_long)",
    "This model's maximum context length is 131072 tokens. However, you requested 150000 tokens."])
    expect(apiError({ error: { code: "request_rejected", message: detail } }, 400)).toMatchObject({ kind: "context", serverMessage: detail });
});

test.each(["200", 200, "ok", "info", "success"])("限额说明附带代码 %j 时保留实际拒绝，排除成功或用量文字", code => {
  for (const [limit, kind] of [
    ["context_length_exceeded", "context"], ["insufficient_user_quota", "quota"], ["pre_consume_token_quota_failed", "quota"],
  ]) {
    const error = { code: limit };
    const denial = { code, message: "credit exhausted sk-secret" };
    const expected = { kind, status: 200, serverMessage: "credit exhausted [已隐藏]" };
    // 限额码有配对原文时先保留它，缺失时才用另一层的具体说明。
    const summary = { ...expected, serverMessage: "外层概述" };
    expect(limitError(200, [{ code: limit, error: denial, message: "外层概述" }])).toMatchObject(summary);
    expect(limitError(200, [{ ...denial, error: { code: limit, message: "外层概述" } }])).toMatchObject(summary);
    expect(limitError(200, [{ code: limit, error: denial }])).toMatchObject(expected);
    expect(limitError(200, [{ ...denial, error }])).toMatchObject(expected);
    expect(limitError(200, [{ code: limit, error: { message: denial.message } }, { message: "其他说明" }])).toMatchObject(expected);
    expect(limitError(200, [{ code: limit, error: { message: denial.message }, message: "外层说明" }])).toMatchObject(expected);
    const usage = { error: { code, message: "usage: 25 tokens" } };
    for (const detail of [{ ...error, message: denial.message }, { error: { ...error, message: denial.message } }]) {
      expect(limitError(200, [usage, detail])).toMatchObject(expected);
      expect(limitError(200, [detail, usage])).toMatchObject(expected);
    }
    for (const message of ["成功", "ok", "success", "计费用量"]) {
      const meta = { code, message };
      expect(limitError(200, [{ error, ...denial }, meta])).toMatchObject(expected);
      expect(limitError(200, [{ error, ...meta }, denial])).toMatchObject(expected);
      expect(limitError(200, [{ error, ...meta }])).toMatchObject({ ...expected, serverMessage: limit });
    }
  }
});

test.each(["200", 200, "ok", "info", "success"])("图片失败附带代码 %j 时先选具体拒绝，再选元数据说明", async code => {
  const stale = { status: "failed", code, message: "系统用量" };
  const nested = { message: "服务概述", error: { code, message: "系统用量" } };
  for (const reason of [undefined, "image_denied"]) {
    const detail = { code: reason, message: "仅显示这条失败 sk-unavailable" };
    for (const denial of [detail, { error: detail }, { ...detail, error: { code: "insufficient_user_quota" } }]) {
      for (const [outer, item] of [[stale, denial], [denial, stale], [nested, denial], [denial, nested]]) {
        const response = Response.json({ ...outer, data: [{ ...item, url: "https://example.test/old" }] });
        await expect(readToolPayload(response, "image")).rejects.toMatchObject({
          status: 200, serverMessage: "仅显示这条失败 [已隐藏]",
        });
      }
    }
  }
});

test("事件只补充缺少的错误字段，已有错误码和脱敏说明保持两参数调用的优先级", () => {
  const inner = { error: { code: "context_length_exceeded", message: "超限 sk-private" } };
  const outer = { code: "insufficient_user_quota", message: "外层说明" };
  const expected = { kind: "context", status: 200, serverMessage: "超限 [已隐藏]" };
  expect(apiError(inner, 200)).toMatchObject(expected);
  expect(apiError(inner, 200, outer)).toMatchObject(expected);
  expect(apiError({ error: { code: inner.error.code } }, 200, outer)).toMatchObject({ ...expected, serverMessage: outer.message });
  expect(apiError({ message: inner.error.message }, 200, outer)).toMatchObject({ ...expected, kind: "quota" });
});

test("两层中显式 error 的说明与代码优先于平铺字段，两个 error 冲突时以 response.error 为准", () => {
  const response = { status: "failed", code: "model_not_found", message: "普通说明" };
  const event = { error: { code: "context_length_exceeded", message: "真实拒绝 sk-dummy" } };
  const expected = { kind: "context", status: 200, serverMessage: "真实拒绝 [已隐藏]" };
  expect(apiError(response, 200, event)).toMatchObject(expected);
  expect(apiError({ ...response, error: { code: event.error.code } }, 200, event)).toMatchObject(expected);
  expect(apiError({ ...response, error: { message: event.error.message } }, 200, event)).toMatchObject(expected);
  expect(apiError({ ...response, error: { code: "insufficient_user_quota", message: "余额不足" } }, 200, event))
    .toMatchObject({ kind: "quota", status: 200, serverMessage: "余额不足" });
});

test("网关纯文本错误保留服务端说明，HTML 和损坏的 JSON 不回显", async () => {
  const err = await responseError(new Response("渠道拒绝 SK-do-not-show", { status: 502 }));
  expect(err).toMatchObject({ status: 502, message: "渠道拒绝 [已隐藏]", serverMessage: "渠道拒绝 [已隐藏]" });
  for (const text of ["<html><body>私有页面</body></html>", '{"message":"内部片段",', "<h1>服务器</h1>"]) {
    const error = await responseError(new Response(text, { status: 503 }));
    expect(error.status).toBe(503);
    expect(error.message).not.toMatch(/html|内部片段|私有页面|服务器|SyntaxError/);
    expect(error.serverMessage).toBeUndefined();
  }
});

test.each([
  "该模型不支持参数 <temperature>", "上游拒绝 <model_id> 参数", "[quota] Limits reached", "[provider-A] first error",
  "[RateLimitError]: retry later", "[网关]：请稍后", "channel <foo> does not support /v1/alpha/search",
])(
  "纯文本和 JSON 中的参数说明 %s 不被误当作 HTML 或损坏的 JSON", async message => {
    for (const response of [
      new Response(message, { status: 500 }),
      Response.json({ error: { message } }, { status: 500 }),
    ]) expect((await responseError(response)).serverMessage).toBe(message);
  },
);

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
