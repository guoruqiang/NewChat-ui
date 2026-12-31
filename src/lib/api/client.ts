import { recordUsage } from "@/features/usage/store";
import { onHistoryRemoval } from "@/lib/storage";
import { site } from "@/config/site";
import { authStore, expireSession } from "@/features/auth/auth-store";
import { readOAuthQuota } from "@/features/auth/oauth";
import { ApiError, type ApiClient, type ChatDelta, type Balance, type Session } from "@/lib/types";
import type { ImageEndpoints } from "./images";
import { compactionHeaders } from "./compaction";
import { isAbortError } from "./errors";
import { listModels, readData, requestWithKey, viaBackend } from "./http";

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
    let pending: string | undefined;
    let usage: ChatDelta["usage"];
    const sent = new Map<object, string>();
    const stop = onHistoryRemoval(session.accountId, undefined, () => { pending = undefined; sent.clear() });
    const finishImage: NonNullable<ImageEndpoints["finish"]> = async (body, tokens, svg) => {
      const model = sent.get(body);
      if (!model) return;
      sent.delete(body);
      await recordUsage(session, model, options.threadId, tokens);
      if (svg) await recordUsage(session, svg.model, options.threadId, svg.usage, 0);
    };
    // 有后端时每轮对话按编号暂存，关闭页面后可以取回。临时聊天只转发，不暂存。
    const jobs = viaBackend(session) && options.threadId && options.reply && !options.imageTask
      ? (await import("../reply-jobs")).trackReply(session, options) : undefined;
    function finish(tokens = usage) {
      if (!pending) return;
      const model = pending;
      pending = undefined;
      options.task?.clearIdleTimer();
      return jobs ? jobs.settle(tokens) : recordUsage(session!, model, options.threadId, tokens);
    }
    const post = (path: string) => (body: object) => withSession(async current => {
      signal.throwIfAborted();
      if (session !== current) throw new DOMException("会话已切换", "AbortError");
      const chat = path !== "/v1/alpha/search";
      if (chat) {
        usage = undefined;
        pending = options.model;
      }
      const response = jobs && chat ? await jobs.send(path, body) : await requestWithKey(current, path, {
        method: "POST", signal, headers: { "Content-Type": "application/json", ...compactionHeaders(body) }, body: JSON.stringify(body),
      });
      if (session !== authStore.getSession()) throw new DOMException("会话已切换", "AbortError");
      return response;
    });
    try {
      const search = post("/v1/alpha/search");
      const imagePost = (path: string): ImageEndpoints["generate"] => (body, currentSignal, meta) => withSession(async current => {
        currentSignal.throwIfAborted();
        if (session !== current) throw new DOMException("会话已切换", "AbortError");
        sent.set(body, meta.model);
        const response = await requestWithKey(current, path, {
          method: "POST", signal: currentSignal,
          headers: body instanceof FormData ? undefined : { "Content-Type": "application/json" },
          body: body instanceof FormData ? body : JSON.stringify(body),
        });
        if (session !== authStore.getSession()) throw new DOMException("会话已切换", "AbortError");
        return response;
      });
      const images: ImageEndpoints = {
        generate: imagePost("/v1/images/generations"), edit: imagePost("/v1/images/edits"), finish: finishImage,
        job: viaBackend(session) ? (body, meta, task) => withSession(async current => {
          const { drawImage } = await import("../image-jobs");
          signal.throwIfAborted();
          if (current !== session || authStore.getSession() !== session) throw new DOMException("会话已切换", "AbortError");
          return drawImage(session, options, body, meta, task);
        }) : undefined,
      };
      if (options.imageTask) {
        const { requestImage } = await import("./images");
        yield { drawing: true };
        const result = await requestImage(options.imageTask, options, images);
        yield { drawing: false, ...result };
        return;
      }
      const stream = options.compact
        ? (await import("./responses")).compactResponses(options, post("/v1/responses"))
        : options.protocol === "chat"
        ? (await import("./chat-completions")).streamChatCompletions(options, post("/v1/chat/completions"), search, images, finish)
        : (await import("./responses")).streamResponses(options, post("/v1/responses"), search, images, finish);
      for await (const delta of stream) {
        if (delta.usage) usage = delta.usage;
        yield delta;
      }
    } catch (error) {
      if (error instanceof ApiError && error.kind === "auth") throw error;
      if (signal.aborted || jobs?.removed || isAbortError(error)) return;
      if (!options.imageTask && options.protocol !== "chat" && error instanceof ApiError && error.kind === "server" &&
          (error.status === 404 || error.status === 405)) {
        throw new ApiError("server", "无法访问 /v1/responses。请检查接口地址，或在「设置 → 模型」中将此模型的对话接口改为 /v1/chat/completions。", error.status, error.serverMessage);
      }
      throw error;
    } finally {
      stop();
      if (jobs) await jobs.close(usage);
      else await finish();
      await Promise.all([...sent.keys()].map(body => finishImage(body)));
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
