import { beforeEach, expect, test, vi } from "vitest";
import { site } from "@/config/site";
import { authStore, getAuthNotice, signInWithApiKey } from "@/features/auth/auth-store";
import { login, sse } from "@/test/chat";
import type { ChatDelta } from "@/lib/types";
import { apiClient } from "./client";
import { takeVerifiedModels, verifyApiKey } from "./http";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock.mockReset());
  await login();
});

function chat(signal = new AbortController().signal) {
  return apiClient.streamChat({
    model: site.defaultModel,
    messages: [{ role: "user", content: "问题" }],
    temperature: 0,
    signal,
  });
}

test("未登录时拒绝请求", async () => {
  await authStore.signOut();
  await expect(apiClient.listModels()).rejects.toMatchObject({ kind: "auth" });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("只保留可对话的 OpenAI 兼容模型，保留接口顺序并补全显示信息", async () => {
  const models = [
    site.defaultModel, "gpt-image-1", "dall-e-3", "text-embedding-3-small",
    "bge-reranker", "image-understanding",
  ].map((id) => ({ id, owned_by: "其他厂商", supported_endpoint_types: ["other", "openai"] }));
  fetchMock.mockResolvedValue(Response.json({
    data: [
      ...models,
      { id: "custom-chat", owned_by: "自定义" },
      { id: "responses-only", supported_endpoint_types: ["openai-response"] },
      { id: "仅支持其他端点", supported_endpoint_types: ["openai-image"] },
      { id: "格式错误", supported_endpoint_types: "openai" },
    ],
  }));
  const defaults = { sendTemperature: true, reasoningEfforts: ["low", "medium", "high", "xhigh"], contextLimit: 120000 };
  await expect(apiClient.listModels()).resolves.toEqual([
    { id: site.defaultModel, label: "GPT-6.3 Astra", vendor: "OpenAI", vision: true, ...defaults, contextLimit: 200000 },
    { id: "image-understanding", label: "image-understanding", vendor: "", vision: false, ...defaults },
    { id: "custom-chat", label: "custom-chat", vendor: "", vision: false, ...defaults },
    { id: "responses-only", label: "responses-only", vendor: "", vision: false, ...defaults },
  ]);
});

const groupFailure = { code: "disabled_group", message: "该账号没有可用模型 sk-offline" };

test.each([
  ["平铺错误", groupFailure],
  ["只有说明", { message: groupFailure.message }],
  ["非数组", { message: groupFailure.message, data: {} }],
  ["声明失败", { status: "failed", ...groupFailure }],
  ["显式错误", { error: groupFailure, data: [{ id: "stale" }] }],
  ["失败标记", { success: false, ...groupFailure, data: [{ id: "stale" }] }],
  ...["failed", "canceled", "cancelled", "incomplete"].map(status =>
    [status, { status, ...groupFailure, data: [{ id: "stale" }] }] as const),
] as const)("HTTP 200 模型列表%s时刷新和验证都拒绝旧结果，保留原会话和脱敏说明", async (_, payload) => {
  const session = authStore.getSession()!;
  const candidate = { ...session, apiKey: "sk-offline" };
  const error = { status: 200, serverMessage: "该账号没有可用模型 [已隐藏]" };
  fetchMock.mockResolvedValueOnce(Response.json(payload)).mockResolvedValueOnce(Response.json(payload));
  await expect(apiClient.listModels()).rejects.toMatchObject(error);
  await expect(verifyApiKey(candidate, new AbortController().signal)).rejects.toMatchObject(error);
  expect(takeVerifiedModels(candidate)).toBeUndefined();
  expect(authStore.getSession()).toBe(session);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("模型列表无说明时保留原格式错误提示，只有安全错误码时显示错误码", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ data: null }))
    .mockResolvedValueOnce(Response.json({ code: groupFailure.code }));
  await expect(apiClient.listModels()).rejects.toMatchObject({ status: 200, message: "无法读取模型列表。" });
  await expect(apiClient.listModels()).rejects.toMatchObject({ status: 200, serverMessage: groupFailure.code });
});

test.each([
  ["disabled_group", "server"], ["model_not_found", "model"], ["context_length_exceeded", "context"],
  ["insufficient_user_quota", "quota"], ["pre_consume_token_quota_failed", "quota"],
].flatMap(([code, kind]) => [[], [{ id: "stale" }]].map(data => ({ code, kind, data, count: data.length }))))(
  "模型列表带明确拒绝码 $code 和 $count 项数据时不能刷新列表或更换账号", async ({ code, kind, data }) => {
    for (const message of ["拒绝访问 sk-offline", undefined]) {
      const old = authStore.getSession()!;
      const failure = { code, message, data };
      const error = { kind, status: 200, serverMessage: message ? "拒绝访问 [已隐藏]" : code };
      fetchMock.mockResolvedValueOnce(Response.json(failure)).mockResolvedValueOnce(Response.json(failure));
      await expect(signInWithApiKey("sk-offline", new AbortController().signal)).rejects.toMatchObject(error);
      expect(authStore.getSession()).toBe(old);
      await expect(apiClient.listModels()).rejects.toMatchObject(error);
      expect((await authStore.bootstrap())?.accountId).toBe(old.accountId);
    }
  },
);

test("合法空模型列表、成功标记和普通业务元数据仍可验证账号并复用列表", async () => {
  const metadata = [
    {}, { message: "暂无可用模型" }, { success: true }, { code: "list_version", message: "列表已更新" },
    ...[0, "0", 200, "200", "ok", "success"].map(code => ({ code, message: "成功" })),
  ];
  for (const item of metadata) {
    for (const data of [[], [{ id: "chat-model" }]]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...item, data }));
      await signInWithApiKey("sk-working", new AbortController().signal);
      expect(authStore.getSession()?.apiKey).toBe("sk-working");
      expect((await apiClient.listModels()).map(model => model.id)).toEqual(data.map(model => model.id));
    }
  }
  expect(fetchMock).toHaveBeenCalledTimes(metadata.length * 2);
});

test("验证模型时合法空列表和成功码仍可用，同一候选会话再次被拒不能取到上次的模型", async () => {
  const candidate = { ...authStore.getSession()!, apiKey: "sk-candidate" };
  const signal = new AbortController().signal;
  for (const code of ["ok", "0"]) {
    fetchMock.mockResolvedValueOnce(Response.json({ code, data: [] }))
      .mockResolvedValueOnce(Response.json({ code, message: "成功", data: [{ id: "chat-model" }] }));
    await expect(apiClient.listModels()).resolves.toEqual([]);
    await verifyApiKey(candidate, signal);
    expect(takeVerifiedModels(candidate)).toMatchObject([{ id: "chat-model" }]);
  }
  fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: "stale" }] }))
    .mockResolvedValueOnce(Response.json({ success: false, ...groupFailure }));
  await verifyApiKey(candidate, signal);
  await expect(verifyApiKey(candidate, signal)).rejects.toMatchObject({ status: 200 });
  expect(takeVerifiedModels(candidate)).toBeUndefined();
});

test("三种请求只发往配置地址，不跟随重定向，密钥只在授权头中", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: {} }))
    .mockResolvedValueOnce(new Response(sse([{ type: "response.output_text.delta", delta: "回答" }, { type: "response.completed" }])));
  await apiClient.listModels();
  await apiClient.getBalance();
  const signal = new AbortController().signal;
  const stream = chat(signal);
  expect((await stream.next()).value).toEqual({ text: "回答" });
  expect((await stream.next()).done).toBe(true);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    site.apiBase + "/v1/models",
    site.apiBase + "/api/usage/token/",
    site.apiBase + "/v1/responses",
  ]);
  for (const [, init] of fetchMock.mock.calls) {
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-test");
    expect(String(init?.body)).not.toContain("sk-test");
  }
  const [, init] = fetchMock.mock.calls[2];
  expect(init?.method).toBe("POST");
  expect(init?.signal).toBe(signal);
  expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  expect(JSON.parse(String(init?.body))).toEqual({
    model: site.defaultModel, stream: true, temperature: 0, store: false,
    input: [{ role: "user", content: "问题" }],
    include: ["reasoning.encrypted_content"],
    tools: [
      expect.objectContaining({ type: "function", name: "web_run" }),
      expect.objectContaining({ type: "function", name: "calculate" }),
      expect.objectContaining({ type: "function", name: "count_text" }),
      expect.objectContaining({ type: "function", name: "generate_image" }),
    ],
  });
});

test.each([
  { action: "模型列表", run: () => apiClient.listModels() },
  { action: "余额", run: () => apiClient.getBalance() },
  { action: "对话", run: () => chat().next() },
])("$action 接口返回 401 时清理当前会话并提示重新登录", async ({ run }) => {
  fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
  await expect(run()).rejects.toMatchObject({ kind: "auth", status: 401 });
  expect(authStore.getSession()).toBeNull();
  expect(getAuthNotice()).toContain("登录");
  expect(await authStore.bootstrap()).toBeNull();
});

test("旧请求的 401 不会清除后续登录的新会话", async () => {
  fetchMock.mockImplementationOnce(async () => {
    await login("sk-next");
    return new Response(null, { status: 401 });
  });
  await expect(apiClient.listModels()).rejects.toMatchObject({ kind: "auth" });
  expect(authStore.getSession()?.apiKey).toBe("sk-next");
  expect(getAuthNotice()).toBeNull();
});

test.each(["responses", "chat"] as const)("%s 已收到 401 后停止读取正文仍清除当前会话，搜索和生图也不续发", async protocol => {
  for (const tool of ["", "web_run", "generate_image"]) {
    await login();
    const controller = new AbortController();
    const { signal } = controller;
    fetchMock.mockClear();
    if (tool) {
      const fn = { name: tool, arguments: tool === "web_run" ? '{"search_query":[{"q":"天气"}]}' : '{"prompt":"雨景"}' };
      fetchMock.mockResolvedValueOnce(Response.json(protocol === "responses"
        ? { output: [{ type: "function_call", call_id: "c", ...fn }] }
        : { choices: [{ message: { tool_calls: [{ id: "c", function: fn }] }, finish_reason: "tool_calls" }] }));
    }
    fetchMock.mockImplementationOnce(async () => new Response(new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(signal.reason);
      },
    }), { status: 401 }));
    await expect(async () => {
      for await (const _ of apiClient.streamChat({ protocol, model: site.defaultModel, messages: [], signal })) { /* 读到错误 */ }
    }).rejects.toMatchObject({ kind: "auth", status: 401 });
    expect(authStore.getSession()).toBeNull();
    expect(getAuthNotice()).toContain("HTTP 401");
    expect(fetchMock).toHaveBeenCalledTimes(tool ? 2 : 1);
  }
});

test.each([
  { data: { user_quota: { total_available: 750000 }, total_available: 0 }, expected: { account: 1.5, token: 0 } },
  { data: { total_available: 125000 }, expected: { token: 0.25 } },
  { data: { unlimited_quota: false, total_available: -125000 }, expected: { token: -0.25 } },
  { data: { unlimited_quota: true }, expected: { token: "unlimited" } },
  {
    data: { unlimited_quota: true, total_available: -252069450, user_quota: { total_available: 750000 } },
    expected: { account: 1.5, token: "unlimited" },
  },
  { data: { user_quota: { total_available: 0 } }, expected: { account: 0 } },
  { data: {}, expected: null },
])("按接口的限额标记和可用金额解析余额 $data", async ({ data, expected }) => {
  fetchMock.mockResolvedValue(Response.json({ data }));
  await expect(apiClient.getBalance()).resolves.toStrictEqual(expected);
});

test("仅余额接口对 429 静默处理，不自动重试", async () => {
  fetchMock.mockImplementation(async () => new Response(null, { status: 429 }));
  await expect(apiClient.getBalance()).resolves.toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
  await expect(apiClient.listModels()).rejects.toMatchObject({ kind: "rate" });
});

test("请求前已取消或 fetch 时中止都正常结束", async () => {
  const controller = new AbortController();
  controller.abort();
  expect((await chat(controller.signal).next()).done).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockRejectedValue(new DOMException("停止", "AbortError"));
  expect((await chat().next()).done).toBe(true);
});

test("网络中断、无效响应和 HTTP 200 内的错误对象分开处理", async () => {
  fetchMock
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(new Response("<html></html>"))
    .mockResolvedValueOnce(Response.json({ error: { code: "model_not_found" } }));
  await expect(apiClient.listModels()).rejects.toMatchObject({ kind: "network" });
  await expect(apiClient.listModels()).rejects.toMatchObject({ kind: "server" });
  await expect(chat().next()).rejects.toMatchObject({ kind: "model" });
});

test("常规和流内错误均不回显接口返回的密钥", async () => {
  const payload = { error: { message: "服务异常，令牌 sk-test" } };
  fetchMock
    .mockResolvedValueOnce(Response.json(payload, { status: 500 }))
    .mockResolvedValueOnce(new Response(sse([payload])));
  const expected = { kind: "server", message: "服务异常，令牌 [已隐藏]" };
  await expect(apiClient.listModels()).rejects.toMatchObject(expected);
  await expect(chat().next()).rejects.toMatchObject(expected);
});

const p5 = {
  code: "context_length_exceeded",
  message: "Your input exceeds the context window of this model. Please adjust your input and try again.",
};

test.each(["responses", "chat"] as const)("%s 协议在 HTTP、JSON 和流内上下文超限时保留状态和说明", async protocol => {
  const failed = protocol === "responses"
    ? { type: "response.failed", response: { status: "failed", error: p5 } }
    : { error: p5 };
  for (const res of [
    Response.json({ error: p5 }, { status: 400 }), Response.json({ error: p5 }), new Response(sse([failed])),
    new Response("请求体过大 sk-fake", { status: 413 }),
  ]) {
    fetchMock.mockResolvedValueOnce(res);
    await expect(apiClient.streamChat({
      protocol, model: site.defaultModel, messages: [], signal: new AbortController().signal,
    }).next()).rejects.toMatchObject({
      kind: "context", status: res.status, serverMessage: res.status === 413 ? "请求体过大 [已隐藏]" : p5.message,
    });
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

test.each([["insufficient_user_quota", "quota"], [p5.code, "context"]])(
  "Responses 的 HTTP 200 失败兼容嵌套、平铺和事件顶层的 %s 错误", async (code, kind) => {
    const info = { code, message: "拒绝 sk-masked" };
    for (const res of [
      Response.json({ status: "failed", ...info, output: [] }),
      ...[{ response: { error: info } }, { response: { status: "failed", ...info } }, { error: info }, info]
        .map(fields => new Response(sse([{ type: "response.failed", ...fields }]))),
    ]) {
      fetchMock.mockResolvedValueOnce(res);
      await expect(chat().next()).rejects.toMatchObject({ kind, status: 200, serverMessage: "拒绝 [已隐藏]" });
    }
  },
);

test.each(["responses", "chat"] as const)("%s 错误逐项优先内层，空值使用外层说明与错误码", async protocol => {
  for (const failure of [
    { error: null, ...p5 },
    { error: { code: p5.code }, message: p5.message },
    { error: { message: "原说明 sk-fake" }, code: p5.code, message: "外层说明" },
    { error: { code: p5.code, message: "原说明 sk-fake" }, code: "insufficient_user_quota" },
  ]) {
    const event = protocol === "chat" ? { type: "error", ...failure } : { type: "response.failed", response: failure };
    for (const res of [Response.json(failure, { status: 400 }), new Response(sse([event]))]) {
      fetchMock.mockResolvedValueOnce(res);
      await expect(apiClient.streamChat({ protocol, model: site.defaultModel, messages: [], signal: new AbortController().signal }).next())
        .rejects.toMatchObject({ status: res.status, kind: "context", serverMessage: failure.error?.message ? "原说明 [已隐藏]" : p5.message });
    }
  }
  expect(fetchMock).toHaveBeenCalledTimes(8);
});

test.each([true, false])("兼容接口显式 error 事件保留上下文错误和已有正文（有前文 %s）", async partial => {
  const events = partial ? [{ choices: [{ delta: { content: "前文" } }] }] : [];
  fetchMock.mockResolvedValueOnce(new Response(sse([...events, { type: "error", ...p5 }])));
  const reader = apiClient.streamChat({ protocol: "chat", model: site.defaultModel, messages: [], signal: new AbortController().signal });
  if (partial) expect((await reader.next()).value).toEqual({ text: "前文" });
  await expect(reader.next()).rejects.toMatchObject({ kind: "context", status: 200, serverMessage: p5.message });
  expect(fetchMock).toHaveBeenCalledOnce();
});

test.each(["responses", "chat"] as const)("%s 断流、无效流和错误响应保留状态且不暴露解析异常", async protocol => {
  for (const [body, kind] of [
    [new ReadableStream({ start(controller) { controller.error(new TypeError("sk-private")); } }), "network"],
    ["data: {sk-private\n\n", "server"],
  ] as const) {
    fetchMock.mockResolvedValueOnce(new Response(body));
    const run = apiClient.streamChat({ protocol, model: site.defaultModel, messages: [], signal: new AbortController().signal });
    await expect(run.next()).rejects.toMatchObject({ kind, status: 200, message: expect.not.stringMatching(/sk-|SyntaxError/) });
  }
});

test.each([404, 405])("HTTP %i 同时保留手动切换说明和脱敏后的渠道错误", async status => {
  fetchMock.mockResolvedValueOnce(new Response("该地址无效 sk-priv", { status }));
  await expect(chat().next()).rejects.toMatchObject({
    status, message: expect.stringMatching(/设置 → 模型.*对话接口/), serverMessage: "该地址无效 [已隐藏]",
  });
  expect(fetchMock).toHaveBeenCalledOnce();
});

test.each(["HTTP", "流内", "流内空错误对象"])("独立搜索回退后遇到上下文超限（%s），不自动重发", async type => {
  const web = { type: "function_call", name: "web_run", arguments: '{"search_query":[{"q":"天气"}]}', call_id: "s" };
  const detail = type === "流内空错误对象" ? { error: null, ...p5 } : { error: p5 };
  fetchMock
    .mockResolvedValueOnce(Response.json({ output: [web] }))
    .mockResolvedValueOnce(Response.json({ error: "channel does not support /v1/alpha/search" }, { status: 500 }))
    .mockResolvedValueOnce(type === "HTTP" ? Response.json({ error: p5 }, { status: 400 })
      : new Response(sse([{ type: "response.failed", response: { status: "failed", ...detail } }])))
    .mockResolvedValueOnce(Response.json({ output: [] }));
  await expect(async () => {
    for await (const _ of chat()) { /* 读取完整请求链 */ }
  }).rejects.toMatchObject({ kind: "context", status: type === "HTTP" ? 400 : 200, serverMessage: p5.message });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test.each(["JSON", "流内"])("回退自带搜索收到明确的 %s 错误码但无说明时，保留两次原因并继续回答", async type => {
  const web = { type: "function_call", name: "web_run", arguments: '{"search_query":[{"q":"天气"}]}', call_id: "s" };
  const error = { code: "tool_unavailable" };
  fetchMock.mockResolvedValueOnce(Response.json({ output: [web] }))
    .mockResolvedValueOnce(Response.json({ error: "channel does not support /v1/alpha/search" }, { status: 500 }))
    .mockResolvedValueOnce(type === "JSON" ? Response.json({ error })
      : new Response(sse([{ type: "response.failed", response: { status: "failed", error } }])))
    .mockResolvedValueOnce(Response.json({ output: [{ type: "message", content: [{ text: "仍可回答" }] }] }));
  const result = [];
  for await (const chunk of chat()) result.push(chunk);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(result)).toMatch(/HTTP 500 channel does not support.*HTTP 200 tool_unavailable/);
  expect(result.at(-1)).toEqual({ text: "仍可回答" });
});

test("自带搜索已收到函数片段后断流，报告 HTTP 200 和网络中断，不重发也不执行工具", async () => {
  const web = { type: "function_call", name: "web_run", arguments: '{"search_query":[{"q":"天气"}]}', call_id: "s" };
  const event = { type: "response.output_item.added", item: { ...web, name: "generate_image", arguments: "" } };
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.error(new TypeError("sk-private"));
      controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"));
      sent = true;
    },
  });
  fetchMock.mockResolvedValueOnce(Response.json({ output: [web] }))
    .mockResolvedValueOnce(Response.json({ error: "channel does not support /v1/alpha/search" }, { status: 500 }))
    .mockResolvedValueOnce(new Response(body));
  const result: ChatDelta[] = [];
  await expect(async () => {
    for await (const chunk of chat()) result.push(chunk);
  }).rejects.toMatchObject({ kind: "network", status: 200 });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(result)).toMatch(/HTTP 500 channel does not support.*HTTP 200 网络连接中断/);
});

test.each(["responses", "chat"] as const)("%s 搜索、生图和改图在 HTTP 500 时向用户和模型提供脱敏纯文本说明", async protocol => {
  for (const [name, args] of [
    ["web_run", { search_query: [{ q: "天气" }] }],
    ["generate_image", { prompt: "日落" }],
    ["edit_image", { prompt: "日落", image_id: "img1" }],
  ] as const) {
    const fn = { name, arguments: JSON.stringify(args) };
    const first = protocol === "responses" ? { output: [{ type: "function_call", call_id: "c", ...fn }] }
      : { choices: [{ message: { tool_calls: [{ id: "c", type: "function", function: fn }] }, finish_reason: "tool_calls" }] };
    const last = protocol === "responses" ? { output: [{ type: "message", content: [{ text: "回答" }] }] }
      : { choices: [{ message: { content: "回答" }, finish_reason: "stop" }] };
    fetchMock.mockClear().mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(new Response("渠道维护 sk-secret", { status: 500 }))
      .mockResolvedValueOnce(Response.json(last));
    const result = [];
    for await (const delta of apiClient.streamChat({
      protocol, model: site.defaultModel, messages: [], signal: new AbortController().signal,
      editableImages: [{ role: "user", image: "data:image/png;base64,YQ==" }],
    })) result.push(delta);
    expect(result.at(-1)).toEqual({ text: "回答" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const text of [JSON.stringify(result), String(fetchMock.mock.calls[2][1]?.body)]) {
      expect(text).toContain("HTTP 500 渠道维护 [已隐藏]");
      expect(text).not.toContain("sk-secret");
    }
  }
});
