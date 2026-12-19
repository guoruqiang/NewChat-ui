import { expect, test, vi, beforeAll } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App, { memory } from "./verified-skeleton";

beforeAll(() => {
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

test("messages and title persist, and reload after remount", async () => {
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(sse([{ choices: [{ delta: { content: "这是回答" } }] }]), { status: 200 })));
  sessionStorage.setItem("k", "sk-test");

  render(<App />);
  await userEvent.type(await screen.findByRole("textbox"), "第一条问题");
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(document.body.textContent).toContain("这是回答"), { timeout: 8000 });

  // 会话列表和消息都写进了存储
  await waitFor(() => expect([...memory.keys()].some((k) => k.startsWith("new-api-chat:demo:messages:"))).toBe(true), { timeout: 8000 });
  await waitFor(() => expect(memory.get("new-api-chat:demo:threads") ?? "").toContain("第一条问题"), { timeout: 8000 });

  // simulate a page reload: fresh mount, same storage
  cleanup();
  render(<App />);
  const item = await screen.findByText("第一条问题", {}, { timeout: 8000 });
  await userEvent.click(item);
  await waitFor(() => expect(document.body.textContent).toContain("这是回答"), { timeout: 8000 });
});
