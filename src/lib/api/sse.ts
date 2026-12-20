import { ApiError, type ChatDelta } from "@/lib/types";
import { apiError, isAbortError, networkError } from "./errors";

type ChatChunk = {
  error?: unknown;
  choices?: { delta?: { content?: unknown; reasoning_content?: unknown } }[];
};

export function parseDelta(chunk: ChatChunk): ChatDelta | null {
  if (chunk?.error) throw apiError(chunk);
  const delta = chunk?.choices?.[0]?.delta;
  const text = delta?.content;
  const reasoning = delta?.reasoning_content;
  const result: ChatDelta = {};
  if (typeof text === "string" && text) result.text = text;
  if (typeof reasoning === "string" && reasoning) result.reasoning = reasoning;
  return result.text || result.reasoning ? result : null;
}

export async function* parseSSE(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<ChatDelta, void> {
  for await (const chunk of readEvents(stream, signal)) {
    const delta = parseDelta(chunk);
    if (delta) yield delta;
  }
}

export async function* readEvents(stream: ReadableStream<Uint8Array>, signal?: AbortSignal, status?: number, received?: (bytes: number) => void) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const cancel = () => {
    // 网络中断时流可能已处于错误状态，取消失败不应覆盖原错误。
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", cancel);
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (value?.length) received?.(value.length)
      // UTF-8 字符、单行 JSON 都可能跨包。读到 EOF 时处理没有换行的末行。
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r\n?|\n/);
      buffer = done ? "" : lines.pop() ?? "";
      for (const line of lines) {
        if (signal?.aborted) return;
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") return;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          throw new ApiError("server", "无法解析对话内容，请重试。", status);
        }
        if (!chunk || typeof chunk !== "object") throw new ApiError("server", "对话响应格式有误。", status);
        yield chunk as Record<string, unknown>;
      }
      if (done) return;
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) return;
    throw networkError(error, status);
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
