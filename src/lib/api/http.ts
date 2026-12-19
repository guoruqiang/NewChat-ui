import { getModelInfo } from "@/config/models";
import { ApiError, type ModelInfo, type Session } from "@/lib/types";
import { apiError, networkError, responseError } from "./errors";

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
  if (res.status === 401) throw apiError(null, 401);
  if (!res.ok) throw await responseError(res);
  return res;
}

export async function readData<T>(res: Response): Promise<T | undefined> {
  const payload = await res.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) throw new ApiError("server", "无法解析服务返回的数据。");
    throw networkError(error);
  });
  if (payload?.error || payload?.success === false) throw apiError(payload);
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
  const data = await readData<Model[]>(await requestWithKey(session, "/v1/models", { signal, cache: "no-store" }));
  if (!Array.isArray(data)) throw new ApiError("server", "无法读取模型列表。");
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
  verified.set(candidate, await loadModels(candidate, signal));
}

export function takeVerifiedModels(session: Session) {
  const models = verified.get(session);
  verified.delete(session);
  return models;
}

export async function listModels(session: Session) {
  return takeVerifiedModels(session) ?? loadModels(session);
}
