import { expect, test, vi, beforeAll } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./verified-skeleton";

beforeAll(() => {
  // jsdom gaps commonly needed by chat UIs
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  (globalThis as any).IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as any;
});

function sse(chunks: object[]) {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
}

test("send a message and render the streamed reply", async () => {
  const calls: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
    return new Response(sse([
      { choices: [{ delta: { reasoning_content: "先想一下" } }] },
      { choices: [{ delta: { content: "你好，" } }] },
      { choices: [{ delta: { content: "世界" } }] },
    ]), { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }));
  sessionStorage.setItem("k", "sk-test");

  render(<App />);
  const box = await screen.findByRole("textbox");
  await userEvent.type(box, "介绍一下你自己");
  await userEvent.keyboard("{Enter}");

  await waitFor(() => expect(calls.length).toBe(1), { timeout: 8000 });
  expect(calls[0].url).toBe(`${location.origin}/v1/chat/completions`);
  expect(calls[0].headers.Authorization).toBe("Bearer sk-test");
  expect(calls[0].body.stream).toBe(true);
  expect(calls[0].body.messages.at(-1)).toEqual({ role: "user", content: "介绍一下你自己" });
  await waitFor(() => expect(document.body.textContent).toContain("你好，世界"), { timeout: 8000 });
});
