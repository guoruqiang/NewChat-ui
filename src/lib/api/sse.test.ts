import { expect, test, vi } from "vitest";
import { parseSSE } from "./sse";

const encoder = new TextEncoder();

function body(data: string, splitBytes = false) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = encoder.encode(data);
      if (splitBytes) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      } else {
        controller.enqueue(bytes);
      }
      controller.close();
    },
  });
}

function event(delta: object) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\r\n\r\n`;
}

test("逐字节拆包后能还原中文和思考增量，跳过注释、角色和空块", async () => {
  const data = ": ping\r\n\r\n" +
    event({ role: "assistant", content: "" }) +
    event({ reasoning_content: "先想想" }) +
    event({ content: "世界" }) +
    event({ content: "好！" }) +
    "data: [DONE]\n\n";
  const chunks = [];
  for await (const chunk of parseSSE(body(data, true))) chunks.push(chunk);
  expect(chunks).toEqual([{ reasoning: "先想想" }, { text: "世界" }, { text: "好！" }]);
});

test("同一包内的 [DONE] 立即停止解析并释放未关闭的连接", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(event({ content: "答" }) + "data:[DONE]\n\ndata: 错误\n"));
    },
    cancel,
  });
  const reader = parseSSE(stream);
  expect(await reader.next()).toEqual({ done: false, value: { text: "答" } });
  expect((await reader.next()).done).toBe(true);
  expect(stream.locked).toBe(false);
  expect(cancel).toHaveBeenCalledOnce();
});

test("流末尾没有换行也保留最后一条增量", async () => {
  const data = event({ reasoning_content: "思考", content: "正文" }).trimEnd();
  const reader = parseSSE(body(data));
  expect((await reader.next()).value).toEqual({ reasoning: "思考", text: "正文" });
  expect((await reader.next()).done).toBe(true);
});

test("流中间出现 error 时先保留前文，再按接口错误归类", async () => {
  const data = event({ content: "前文" }) +
    'data: {"error":{"code":"insufficient_user_quota"}}\n\n' +
    "data: [DONE]\n\n";
  const reader = parseSSE(body(data));
  expect((await reader.next()).value).toEqual({ text: "前文" });
  await expect(reader.next()).rejects.toMatchObject({ kind: "quota" });
});

test("无法解析的 JSON 归为服务端错误", async () => {
  await expect(parseSSE(body("data: {")).next()).rejects.toMatchObject({ kind: "server" });
});

test("等待下一包时主动停止，不报错且取消读取", async () => {
  const cancel = vi.fn();
  const signal = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(event({ content: "已有回答" })));
    },
    cancel,
  });
  const reader = parseSSE(stream, signal.signal);
  expect((await reader.next()).value).toEqual({ text: "已有回答" });
  const pending = reader.next();
  signal.abort();
  expect((await pending).done).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
});

test("读取时遇到 AbortError 正常结束，其他断流错误提示网络中断", async () => {
  function broken(error: unknown) {
    return new ReadableStream<Uint8Array>({ start: (controller) => controller.error(error) });
  }
  const stopped = parseSSE(broken(new DOMException("停止", "AbortError")));
  expect((await stopped.next()).done).toBe(true);
  await expect(parseSSE(broken(new TypeError())).next()).rejects.toMatchObject({ kind: "network" });
});
