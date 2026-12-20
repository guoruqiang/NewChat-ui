import { getModelInfo } from "@/config/models";
import { ApiError, type ModelInfo, type Session } from "@/lib/types";
import { apiError, emptyResultError, isCallFailure, networkError, readJson, responseError } from "./errors";

export async function requestWithKey({ apiKey, apiBase }: Session, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  let res: Response;
  try {
    res = await fetch(apiBase + path, {
      ...init,
      headers,
      redirect: "error",
      credentials: "omit",
    });
  } catch (error) {
    throw networkError(error);
  }
  if (!res.ok) throw await responseError(res);
  return res;
}

export async function readData<T>(res: Response): Promise<T | undefined> {
  const payload = await readJson(res);
  if (payload?.error || payload?.success === false) throw apiError(payload, res.status);
  return payload?.data;
}

interface Model {
  id: string;
  owned_by?: string;
  supported_endpoint_types?: string[];
}

// 有些站点也会给绘图、嵌入和重排模型标记 OpenAI 兼容端点。
const nonChatModel = /(?:^|[./_-])(?:gpt-image|dall-e|embeddings?|rerank(?:er)?)(?:$|[./_-])/i;

async function loadModels(session: Session, signal?: AbortSignal): Promise<ModelInfo[]> {
  const res = await requestWithKey(session, "/v1/models", { signal, cache: "no-store" });
  const payload = await readJson(res);
  // 验证密钥也走这条路径。明确失败时不能拿随响应附带的模型列表切换账号。
  if (isCallFailure(payload)) throw apiError(payload, res.status);
  const data: Model[] | undefined = payload?.data;
  if (!Array.isArray(data)) {
    throw emptyResultError(res.status, payload) ?? new ApiError("server", "无法读取模型列表。", res.status);
  }
  // 合法列表也能附带说明或业务码。只按明确的分组拒绝和已识别的模型、额度、上下文错误码拦截。
  const code = typeof payload.code === "string" ? payload.code.trim() : "";
  if (code && (code === "disabled_group" || apiError({ code }, res.status).kind !== "server")) {
    throw apiError(payload, res.status);
  }
  return data
    .filter((model) =>
      typeof model?.id === "string" && model.id.trim() &&
      (model.supported_endpoint_types === undefined ||
        (Array.isArray(model.supported_endpoint_types) &&
          model.supported_endpoint_types.some(type =>
            ["openai", "openai-response", "openai-responses", "responses"].includes(type)))) &&
      !nonChatModel.test(model.id)
    )
    .map(({ id, owned_by }) => getModelInfo(id, typeof owned_by === "string" ? owned_by : undefined));
}

// 验证新密钥的请求不属于当前会话。验证成功后，模型选择器直接使用这次的结果。
const verified = new WeakMap<Session, ModelInfo[]>();

export async function verifyApiKey(candidate: Session, signal: AbortSignal) {
  verified.delete(candidate);
  const models = await loadModels(candidate, signal);
  verified.set(candidate, models);
  return models;
}

export function takeVerifiedModels(session: Session) {
  const models = verified.get(session);
  verified.delete(session);
  return models;
}

export async function listModels(session: Session) {
  return takeVerifiedModels(session) ?? loadModels(session);
}
