import { beforeEach, expect, test, vi } from "vitest";
import { site } from "@/config/site";
import { authStore, getAuthNotice } from "@/features/auth/auth-store";
import { login, sse } from "@/test/chat";
import { apiClient } from "./client";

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
  await expect(apiClient.listModels()).resolves.toEqual([
    { id: site.defaultModel, label: "GPT-6.3 Astra", vendor: "OpenAI", vision: true },
    { id: "image-understanding", label: "image-understanding", vendor: "其他厂商", vision: false },
    { id: "custom-chat", label: "custom-chat", vendor: "自定义", vision: false },
    { id: "responses-only", label: "responses-only", vendor: "其他", vision: false },
  ]);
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
