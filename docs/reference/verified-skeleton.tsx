import { useMemo } from "react";
import {
  AssistantRuntimeProvider,
  CompositeAttachmentAdapter,
  SimpleImageAttachmentAdapter,
  SimpleTextAttachmentAdapter,
  useLocalRuntime,
  useRemoteThreadListRuntime,
  type ChatModelAdapter,
} from "@assistant-ui/react";
import {
  createLocalStorageAdapter,
  createSimpleTitleAdapter,
  type AsyncStorageLike,
} from "@assistant-ui/core/react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list.aui";

const API_BASE = location.origin;
const getKey = () => sessionStorage.getItem("k") ?? "";

// 1) 模型适配器：浏览器直接请求 New API，逐段产出「到目前为止的完整内容」
const modelAdapter: ChatModelAdapter = {
  async *run({ messages, abortSignal }) {
    const res = await fetch(`${API_BASE}/v1/chat/completions`, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      signal: abortSignal, // 停止生成靠它
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${getKey()}` },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: true,
        messages: messages.map((m) => ({
          role: m.role,
          content: m.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
        })),
      }),
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let text = "";
    let reasoning = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? ""; // 最后一行可能不完整，留到下一轮
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        const delta = JSON.parse(data).choices?.[0]?.delta ?? {};
        reasoning += delta.reasoning_content ?? "";
        text += delta.content ?? "";
        // 有内容才加对应的块：空的文字块会让思考过程提前显示为「已结束」
        yield {
          content: [
            ...(reasoning ? [{ type: "reasoning" as const, text: reasoning }] : []),
            ...(text ? [{ type: "text" as const, text }] : []),
          ],
        };
      }
    }
  },
};

// 2) 本机存储：assistant-ui 自带的适配器，会话列表和消息都由它保存
export const memory = new Map<string, string>();
const storage: AsyncStorageLike = {
  getItem: async (key) => memory.get(key) ?? null,
  setItem: async (key, value) => void memory.set(key, value),
  removeItem: async (key) => void memory.delete(key),
};
const threadListAdapter = createLocalStorageAdapter({
  storage,
  prefix: "new-api-chat:demo:",
  titleGenerator: createSimpleTitleAdapter(),
});

// 3) 组装
export default function App() {
  const attachments = useMemo(
    () =>
      new CompositeAttachmentAdapter([
        new SimpleImageAttachmentAdapter(),
        new SimpleTextAttachmentAdapter(),
      ]),
    [],
  );
  const runtime = useRemoteThreadListRuntime({
    runtimeHook: () => useLocalRuntime(modelAdapter, { adapters: { attachments } }),
    adapter: threadListAdapter,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex h-dvh">
        <aside className="w-64 border-r p-2">
          <ThreadList />
        </aside>
        <main className="min-w-0 flex-1">
          <Thread />
        </main>
      </div>
    </AssistantRuntimeProvider>
  );
}
