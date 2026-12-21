import { expect, test } from "vitest"
import type { AssistantClient } from "@assistant-ui/react"
import { createChatStorage, prefixFor, storage } from "@/lib/storage"
import { readBranch } from "@/features/export/use-export-markdown"
import { login } from "@/test/chat"
import { picture, png } from "@/test/office"
import { offline } from "./offline"

test("离线文件使用静态 Markdown、内联代码颜色、KaTeX 和嵌入图片，只保留可见文字", async () => {
  await login("sk-offline")
  const text = [
    "# 报告", "正文 **粗体** $x^2$ 及 $$\\frac{1}{2}$$", picture,
    "```js\nconst name = 'safe'\n```", "<script>alert(1)</script>", '<img src=x onerror="alert(2)">',
    "![站外图](https://bad.test/a.png)", "[来源](https://bad.test/?token=hidden)", "https://bad.test/", "sk-offline sk-old Bearer abc",
    "```html-widget\n<script src='https://bad.test/'></script>\n```", "[误导](javascript:alert(1))",
  ].join("\n\n")
  const html = await offline("试验 </title><script> sk-offline", text)
  const doc = new DOMParser().parseFromString(html, "text/html")
  expect(doc.querySelector("meta[http-equiv]")?.getAttribute("content")).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:")
  expect(html).not.toMatch(/<script|https?:\/\/|url\(|@font-face|sk-offline|sk-old|Bearer abc|javascript:|onerror/i)
  expect(doc.querySelectorAll("script,a,iframe,link,object,embed")).toHaveLength(0)
  expect(doc.title).toContain("试验 </title><script> [已隐藏]")
  expect(doc.querySelector("strong")?.textContent).toBe("粗体")
  expect(doc.querySelector("header")?.textContent).toContain("导出时间")
  expect(doc.querySelector("pre span[style]")?.textContent).toContain("const")
  expect(doc.querySelectorAll(".katex-html")).toHaveLength(2)
  expect(doc.querySelector("style")?.textContent).toContain(".katex")
  expect(doc.images).toHaveLength(1)
  expect(doc.images[0].src).toBe("data:image/png;base64," + png)
})

test("非当前会话只呈现 headId 的祖先，排除系统、思考、工具数据和其他分支，保留附件里的图", async () => {
  const session = await login()
  const adapter = createChatStorage(session.accountId)
  const { remoteId } = await adapter.initialize("other")
  const key = prefixFor(session.accountId) + "messages:" + remoteId
  const aui = { threads: { item: () => ({ getState: () => ({ remoteId: "main" }) }) } } as unknown as AssistantClient
  const messages = [
    { parentId: null, message: { id: "s", role: "system", content: [{ type: "text", text: "服务端指令" }] } },
    { parentId: "s", message: { id: "q", role: "user", content: [{ type: "text", text: "观察数据" }],
      metadata: { custom: { quote: { text: "可见引用" } } },
      attachments: ["image", "document"].map(type => ({ type, content: [{ type: "image", image: "data:image/png;base64," + png }] })) } },
    { parentId: "q", message: { id: "a", role: "assistant", content: [
      { type: "reasoning", text: "思考过程" }, { type: "text", text: "选定结果 " + session.apiKey },
      { type: "data", name: "task", data: "后台任务" },
    ] } },
    { parentId: "q", message: { id: "b", role: "assistant", content: [{ type: "text", text: "其他分支" }] } },
  ]
  await storage.setItem(key, JSON.stringify({ headId: "a", messages }))
  const html = await offline("当前分支", await readBranch(aui, remoteId))
  expect(html).not.toMatch(/服务端指令|思考过程|后台任务|其他分支|sk-test/)
  const doc = new DOMParser().parseFromString(html, "text/html")
  expect(doc.body.textContent).toMatch(/可见引用.*观察数据.*选定结果 \[已隐藏\]/s)
  expect(doc.images).toHaveLength(1)
  expect(doc.images[0].src).toBe("data:image/png;base64," + png)
  await storage.setItem(key, JSON.stringify({ messages }))
  expect((await readBranch(aui, remoteId)).at(-1)?.body).toBe("其他分支")
  messages[2].parentId = "a"
  await storage.setItem(key, JSON.stringify({ headId: "a", messages }))
  await expect(readBranch(aui, remoteId)).rejects.toThrow("无法读取对话。")
})

test("Markdown 转义和实体还原后仍清理文本与图片属性，异步导出使用启动时的账号", async () => {
  const original = await login("sk-test!suffix")
  const pending = offline("离线", [
    "sk&#45;example Bearer&#32;example",
    picture.replace("苗圃 & field", "sk&#45;example Bearer&#32;example"),
    original.apiKey,
  ].join("\n\n"))
  await login("sk-different")
  const doc = new DOMParser().parseFromString(await pending, "text/html")
  expect(doc.body.textContent).not.toMatch(/sk-example|Bearer example|suffix/)
  expect(doc.images[0].alt).toBe("[已隐藏] Bearer [已隐藏]")
})

test("另一标签刚锁定的当前和非当前会话不再读取正文", async () => {
  const { accountId } = await login()
  const adapter = createChatStorage(accountId)
  const { remoteId } = await adapter.initialize("protected")
  await adapter.updateCustom!(remoteId, { locked: true })
  for (const main of [remoteId, "other"]) {
    const aui = { threads: { item: () => ({ getState: () => ({ remoteId: main }) }) } } as unknown as AssistantClient
    await expect(readBranch(aui, remoteId)).rejects.toThrow("无法读取对话。")
  }
})
