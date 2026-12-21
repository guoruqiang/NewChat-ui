import { recordUsage } from "@/features/usage/store";
import { onHistoryRemoval } from "@/lib/storage";
import { site } from "@/config/site";
import { authStore, expireSession } from "@/features/auth/auth-store";
import { readOAuthQuota } from "@/features/auth/oauth";
import { ApiError, type ApiClient, type ChatDelta, type Balance, type Session } from "@/lib/types";
import { isAbortError } from "./errors";
import { listModels, readData, requestWithKey } from "./http";

async function withSession<T>(run: (session: Session) => Promise<T>, source?: "models") {
  const session = authStore.getSession();
  if (!session) throw new ApiError("auth", "请先登录。");
  try {
    return await run(session);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) expireSession(session, source, error);
    throw error;
  }
}

interface Quota {
  user_quota?: { total_available?: number };
  total_available?: number;
  unlimited_quota?: boolean;
}

function amount(quota: number) {
  const rate = site.quotaDisplayType === "CNY" ? site.usdExchangeRate : 1;
  return (quota / site.quotaPerUnit) * rate;
}

export const apiClient: ApiClient = {
  listModels: () => withSession(listModels, "models"),

  async *streamChat(options) {
    const { signal } = options;
    if (signal.aborted) return;
    const session = authStore.getSession();
    if (!session) throw new ApiError("auth", "请先登录。");
    let pending = false;
    let usage: ChatDelta["usage"];
    const stop = onHistoryRemoval(session.accountId, undefined, () => { pending = false });
    function finish() {
      if (!pending) return;
      pending = false;
      options.task?.clearIdleTimer();
      return recordUsage(session!, options.imageEdit ? options.imageModel ?? site.imageModel : options.model, options.threadId, usage);
    }
    const post = (path: string) => (body: object) => withSession(async current => {
      signal.throwIfAborted();
      if (session !== current) throw new DOMException("会话已切换", "AbortError");
      if (path === "/v1/responses" || path === "/v1/chat/completions" || options.imageEdit && path === "/v1/images/edits") {
        usage = undefined;
        pending = true;
      }
      const response = await requestWithKey(current, path, {
        method: "POST", signal,
        headers: body instanceof FormData ? undefined : { "Content-Type": "application/json" },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
      if (session !== authStore.getSession()) throw new DOMException("会话已切换", "AbortError");
      return response;
    });
    try {
      const search = post("/v1/alpha/search");
      const images = { generate: post("/v1/images/generations"), edit: post("/v1/images/edits") };
      if (options.imageEdit) {
        const { requestImage } = await import("./images");
        yield { drawing: true };
        const result = await requestImage(options.imageEdit, options, images);
        usage = result.usage;
        yield { drawing: false, ...result };
        return;
      }
      const stream = options.protocol === "chat"
        ? (await import("./chat-completions")).streamChatCompletions(options, post("/v1/chat/completions"), search, images, finish)
        : (await import("./responses")).streamResponses(options, post("/v1/responses"), search, images, finish);
      for await (const delta of stream) {
        if (delta.usage) usage = delta.usage;
        yield delta;
      }
    } catch (error) {
      if (error instanceof ApiError && error.kind === "auth") throw error;
      if (signal.aborted || isAbortError(error)) return;
      if (!options.imageEdit && options.protocol !== "chat" && error instanceof ApiError && error.kind === "server" &&
          (error.status === 404 || error.status === 405)) {
        throw new ApiError("server", "无法访问 /v1/responses。请检查接口地址，或在「设置 → 模型」中将此模型的对话接口改为 /v1/chat/completions。", error.status, error.serverMessage);
      }
      throw error;
    } finally {
      stop();
      await finish();
    }
  },

  getBalance: () => withSession(async (session) => {
    let data: Quota | undefined;
    try {
      const response = await requestWithKey(session, "/api/usage/token/", { cache: "no-store" });
      data = await readData<Quota>(response);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) return null;
      if (error instanceof ApiError && error.status === 401) throw error;
      // 令牌用量暂时不可用时，仍可独立读取已授权的账户余额。
      const account = await readOAuthQuota(session);
      if (account === undefined) throw error;
      return { account: amount(account) };
    }
    const userQuota = data?.user_quota?.total_available;
    const account = typeof userQuota === "number" && Number.isFinite(userQuota)
      ? userQuota : await readOAuthQuota(session);
    const token = data?.total_available;
    const balance: Balance = {};
    if (account !== undefined) balance.account = amount(account);
    if (data?.unlimited_quota === true) {
      balance.token = "unlimited";
    } else if (typeof token === "number" && Number.isFinite(token)) {
      balance.token = amount(token);
    }
    return balance.account == null && balance.token == null ? null : balance;
  }),
};
