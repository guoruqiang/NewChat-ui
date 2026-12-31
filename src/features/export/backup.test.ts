import { login } from "@/test/chat"
import { legacyBrowser } from "@/test/legacy"
import { get, keys, set } from "idb-keyval"
import { expect, test, vi } from "vitest"
import { createChatStorage, prefixFor } from "@/lib/storage"
import { exportConversations, importConversations } from "./backup"
import { projectKey, readProjects } from "@/lib/projects"
import * as files from "@/lib/files"

const user = {
  id: "q", role: "user", createdAt: "2026-01-01T00:00:00.000Z", metadata: { custom: {} },
  content: [{ type: "text", text: "问题" }],
  attachments: [
    { id: "pic", type: "image", name: "样图", contentType: "image/png", content: [{ type: "image", image: "data:image/png;base64,AA==" }] },
    { id: "doc", type: "document", name: "报告", contentType: "text/plain", content: [{ type: "text", text: "文档正文" }] },
  ],
}
const answer = {
  role: "assistant", createdAt: user.createdAt, content: [{ type: "text", text: "回答" }],
  metadata: { custom: { secret: "不导出", preset: "research" } },
}
const conversation = {
  status: "regular", title: "导入测试", headId: "a",
  messages: [
    { parentId: null, message: user },
    { parentId: "q", message: { ...answer, id: "a" } },
    { parentId: "q", message: { ...answer, id: "b" } },
  ],
}

test("备份保留分支、标题、图片和文档，追加导入时重建会话编号，保留原账号数据", async () => {
  const source = createChatStorage("source")
  const { remoteId } = await source.initialize("start")
  await source.rename(remoteId, conversation.title)
  await set(prefixFor("source") + "messages:" + remoteId, JSON.stringify(conversation))
  await set(prefixFor("source") + "extra", "不导出")
  const backup = await exportConversations("source")
  expect(backup).not.toContain("不导出")
  expect(backup).not.toContain("research")
  expect(backup).not.toContain("remoteId")
  const target = createChatStorage("target")
  const old = await target.initialize("old")
  expect(await importConversations("target", backup)).toBe(1)
  const { threads } = await target.list()
  expect(threads).toHaveLength(2)
  expect(threads[1].remoteId).toBe(old.remoteId)
  expect(threads[0].remoteId).not.toBe(remoteId)
  expect(threads[0].title).toBe(conversation.title)
  const restored = JSON.parse((await get<string>(prefixFor("target") + "messages:" + threads[0].remoteId))!)
  expect(restored.headId).toBe("a")
  expect(restored.messages.map((item: {parentId: string}) => item.parentId)).toEqual([null, "q", "q"])
  expect(restored.messages[0].message.attachments).toMatchObject(user.attachments)
  expect((await source.list()).threads).toHaveLength(1)
})

test("备份往返保留思考内容和用时，用时格式不对时拒绝导入", async () => {
  const timing = { startedAt: 1000, completedAt: 13000 }
  const message = { ...answer, id: "a", content: [{ type: "reasoning", text: "先想", timing: { ...timing, extra: "不导出" } }, ...answer.content] }
  const source = createChatStorage("thought-source")
  const { remoteId } = await source.initialize("start")
  await set(prefixFor("thought-source") + "messages:" + remoteId,
    JSON.stringify({ ...conversation, messages: [conversation.messages[0], { parentId: "q", message }] }))
  const backup = await exportConversations("thought-source")
  expect(backup).not.toContain("不导出")
  expect(await importConversations("thought-target", backup)).toBe(1)
  const [{ remoteId: copied }] = (await createChatStorage("thought-target").list()).threads
  const restored = JSON.parse((await get<string>(prefixFor("thought-target") + "messages:" + copied))!)
  expect(restored.messages[1].message.content[0]).toEqual({ type: "reasoning", text: "先想", timing })
  await expect(importConversations("thought-target", backup.replace("13000", '"13000"'))).rejects.toThrow("对话备份格式不正确。")
})

test("备份往返仅保留用户引用的原文和消息编号，剔除额外字段并脱敏", async () => {
  const quote = { text: "内容 sk-quoted-secret", messageId: "a", extra: "不导出" }
  const message = { ...user, id: "q2", metadata: { custom: { quote, extra: "不导出" } } }
  const copy = { ...conversation, headId: "q2", messages: [...conversation.messages, { parentId: "a", message }] }
  const source = createChatStorage("quote-source")
  const { remoteId } = await source.initialize("start")
  await set(prefixFor("quote-source") + "messages:" + remoteId, JSON.stringify(copy))
  const backup = await exportConversations("quote-source")
  expect(backup).not.toMatch(/不导出|sk-quoted-secret/)
  await importConversations("quote-target", backup)
  const restored = JSON.parse(await exportConversations("quote-target")).conversations[0].messages
  expect(restored[1].message.metadata.custom).toEqual({})
  expect(restored.at(-1).message.metadata.custom).toEqual({ quote: { text: "内容 [已隐藏]", messageId: "a" } })
  const bad = JSON.parse(backup)
  bad.conversations[0].messages.at(-1).message.metadata.custom.quote.messageId = 42
  await expect(importConversations("quote-bad", JSON.stringify(bad))).rejects.toThrow()
})

test("导入局部修订只保留禁止重发的标记，不恢复选区和授权", async () => {
  const custom = { partialRevision: true, revision: { text: "原文" }, imageEdit: { imageId: "a:0", change: {} }, imageAction: true }
  const messages = [{ ...conversation.messages[0], message: { ...user, metadata: { custom } }, runConfig: { custom } }]
  const data = { format: "new-api-chat/1", conversations: [{ ...conversation, messages, headId: user.id }] }
  await importConversations("selection", JSON.stringify(data))
  const exported = JSON.parse(await exportConversations("selection")).conversations[0].messages[0]
  expect(exported.message.metadata.custom).toEqual({ partialRevision: true })
  expect(exported).not.toHaveProperty("runConfig")
})

test("审查补丁往返只保留用户消息中的只读标记，不恢复目录或运行授权", async () => {
  const custom = { reviewDiff: true, folder: { group: "旧授权" }, mode: "code" }
  const messages = [
    { parentId: null, message: { ...user, metadata: { custom } }, runConfig: { custom } },
    { parentId: "q", message: { ...answer, id: "a", metadata: { custom } } },
    { parentId: "a", message: { ...user, id: "q2", metadata: { custom: { reviewDiff: "true" } } } },
  ]
  const data = { format: "new-api-chat/1", conversations: [{ ...conversation, messages, headId: "q2" }] }
  await importConversations("review", JSON.stringify(data))
  const restored = JSON.parse(await exportConversations("review")).conversations[0].messages
  expect(restored[0].message.metadata.custom).toEqual({ reviewDiff: true })
  expect(restored[0]).not.toHaveProperty("runConfig")
  expect(restored[1].message.metadata.custom).toEqual({})
  expect(restored[2].message.metadata.custom).toEqual({})
})

test("项目和空项目随备份重建，来源、图片和工具结果保留，导入的指令需要用户审核", async () => {
  const data = JSON.stringify({ format: "new-api-chat/1", projects: [
    { name: "论文", instructions: "列出提纲", files: [{ name: "样本", text: "三个样本" }] },
    { name: "未开始", instructions: "", files: [] },
  ], conversations: [{ ...conversation, projectIndex: 0, messages: [
    conversation.messages[0], { parentId: "q", message: { ...answer, id: "a", content: [
      { type: "source", url: "https://example.test/", title: "材料" },
      { type: "data", name: "activity", data: "计算器 · 20" },
      { type: "image", image: "data:image/png;base64,AA==" },
    ] } },
  ] }] })
  await importConversations("papers", data)
  const projects = await readProjects("papers")
  expect(projects).toHaveLength(2)
  expect(projects[0].review).toBe(true)
  const { threads } = await createChatStorage("papers").list()
  expect(threads[0].custom?.projectId).toBe(projects[0].id)
  const copy = JSON.parse(await exportConversations("papers"))
  expect(copy.projects).toEqual(JSON.parse(data).projects)
  expect(copy.conversations[0].projectIndex).toBe(0)
  expect(copy.conversations[0].messages[1].message.content).toHaveLength(3)
  copy.conversations[0].messages[1].message.content[0].url = "javascript:alert(1)"
  await expect(importConversations("reject", JSON.stringify(copy))).rejects.toThrow()
  expect(await get(projectKey("reject"))).toBeUndefined()
  expect(await readProjects("other")).toHaveLength(0)
})

test("缺少 URL.canParse 的旧版浏览器仍能导入带来源的备份，并拒绝无效地址", async () => {
  legacyBrowser()
  const message = (url: string) => ({ ...answer, id: "a", content: [{ type: "source", url, title: "材料" }] })
  const data = (url: string) => JSON.stringify({ format: "new-api-chat/1", conversations: [{ ...conversation,
    messages: [conversation.messages[0], { parentId: "q", message: message(url) }] }] })
  await importConversations("legacy", data("https://example.test/a"))
  const copy = JSON.parse(await exportConversations("legacy"))
  expect(copy.conversations[0].messages[1].message.content[0]).toMatchObject({ url: "https://example.test/a" })
  await expect(importConversations("legacy-bad", data("https://"))).rejects.toThrow()
})

test("含原件的备份保留生成来源，按新会话编号恢复引用", async () => {
  const source = createChatStorage("pictures")
  const { remoteId } = await source.initialize("first")
  await set(prefixFor("pictures") + "messages:" + remoteId, JSON.stringify(conversation))
  const image = new Blob(["abc"], { type: "image/png" })
  const id = await files.saveGeneratedImage(image, "画图.png", remoteId, "pictures")
  // fake-indexeddb 的 structuredClone 不保留 jsdom Blob 的原型。真实 Blob 读写由浏览器套件覆盖。
  const read = vi.spyOn(files, "readOriginal").mockResolvedValue(image)
  const backup = await exportConversations("pictures", true)
  expect(read).toHaveBeenCalledExactlyOnceWith("pictures", id)
  expect(JSON.parse(backup).originals[0]).toMatchObject({ origin: "generated", generatedIn: [0] })
  await importConversations("pictures-new", backup)
  const { threads } = await createChatStorage("pictures-new").list()
  expect(threads[0].remoteId).not.toBe(remoteId)
  expect(await files.listOriginals("pictures-new")).toMatchObject([{ origin: "generated", threads: [threads[0].remoteId] }])
})

test.each(["未知格式", "断开的分支", "重复消息", "外部图片", "系统消息", "无效日期"])("拒绝%s，整批不落盘", async reason => {
  const bad = JSON.parse(JSON.stringify(conversation))
  const first = bad.messages[0].message
  if (reason === "断开的分支") bad.messages[0].parentId = "b"
  if (reason === "重复消息") bad.messages[2].message.id = "a"
  if (reason === "外部图片") first.attachments[0].content[0].image = "https://example.invalid/tracker"
  if (reason === "系统消息") first.role = "system"
  if (reason === "无效日期") first.createdAt = "error"
  const backup = JSON.stringify({ format: reason === "未知格式" ? "other" : "new-api-chat/1", conversations: [conversation, bad] })
  await expect(importConversations("bad", backup)).rejects.toThrow()
  expect((await keys<string>()).some(key => key.startsWith(prefixFor("bad")))).toBe(false)
})

test.each(["work", "code"])("旧备份只还原允许的模式 %s 并支持再次导出", async mode => {
  const account = "legacy-" + mode
  await importConversations(account, JSON.stringify({ format: "new-api-chat/1", conversations: [
    { ...conversation, custom: { mode, arbitrary: "不能导入" } },
  ] }))
  const { threads } = await createChatStorage(account).list()
  expect(threads[0].custom?.mode).toBe(mode)
  expect(threads[0].custom).not.toHaveProperty("arbitrary")
  expect(JSON.parse(await exportConversations(account)).conversations[0].custom).toEqual({ mode })
})

test("置顶锁定归档与记忆往返，重建来源并过滤 PIN、账号、用量和凭据", async () => {
  const source = createChatStorage("organize")
  const { remoteId } = await source.initialize("first")
  const key = prefixFor("organize")
  await source.updateCustom!(remoteId, { pinned: 300, locked: true, mode: "work", hash: "不保留", projectId: "p" })
  await source.archive(remoteId)
  await set(key + "messages:" + remoteId, JSON.stringify(conversation))
  await set(key + "projects", [{ id: "p", name: "备份项目", instructions: "保留", pinned: 33, files: [] }])
  await set(key + "memories", [{ id: "m", text: "内容 sk-private", created: 1, source: remoteId, hash: "不保留" }])
  await set(key + "usage", [{ input: 777 }])
  localStorage.setItem(key + "lock", "不保留")
  const backup = await exportConversations("organize")
  expect(backup).not.toMatch(/sk-private|777|不保留|hash|salt|remoteId/)
  expect(backup).not.toContain(remoteId)
  await importConversations("organize-restored", backup)
  const [thread] = (await createChatStorage("organize-restored").list()).threads
  expect(thread).toMatchObject({ status: "archived", custom: { pinned: 300, locked: true, mode: "work" } })
  const [project] = await readProjects("organize-restored")
  expect(project).toMatchObject({ review: true, pinned: 33, id: thread.custom?.projectId })
  expect(await get(prefixFor("organize-restored") + "memories")).toMatchObject([
    { source: thread.remoteId, text: "内容 [已隐藏]", created: 1 },
  ])
  for (const patch of [{ locked: 5 }, { pinned: -1 }]) {
    const invalid = JSON.parse(backup)
    Object.assign(invalid.conversations[0].custom, patch)
    await expect(importConversations("bad-organize", JSON.stringify(invalid))).rejects.toThrow()
  }
  const invalid = JSON.parse(backup)
  invalid.memories[0].source = "999"
  await expect(importConversations("bad-organize", JSON.stringify(invalid))).rejects.toThrow()
  expect(await get(prefixFor("bad-organize") + "memories")).toBeUndefined()
})

test("独立记忆可以备份，外部记忆必须复核，超限整批拒绝且不覆盖本机数据", async () => {
  const key = prefixFor("only-memories") + "memories"
  const memory = { id: "m", text: "本机偏好", created: 1, source: "deleted" }
  await set(key, [memory])
  const backup = JSON.parse(await exportConversations("only-memories"))
  expect(backup.conversations).toEqual([])
  expect(backup.memories).toEqual([{ ...memory, source: "-1" }])
  backup.memories[0].review = false
  await importConversations("review", JSON.stringify(backup))
  expect(await get(prefixFor("review") + "memories")).toMatchObject([{ text: "本机偏好", review: true }])
  backup.conversations = [conversation]
  backup.memories = Array(100).fill(backup.memories[0])
  await expect(importConversations("only-memories", JSON.stringify(backup))).rejects.toThrow(/超过 100 条/)
  expect(await get(key)).toEqual([memory])
  expect(await get(prefixFor("only-memories") + "threads")).toBeUndefined()
})

test("页面与原分支来源重建编号，同名页面不覆盖，不授予定时运行或目录访问", async () => {
  const source = "page-source", target = "page-restored"
  const { remoteId } = await createChatStorage(source).initialize("original")
  await set(prefixFor(source) + "messages:" + remoteId, JSON.stringify(conversation))
  const page = { id: "page", title: "试验", updated: 100, blocks: [
    { id: "one", type: "paragraph", text: "回答 sk-fake-secret", source: { threadId: remoteId, messageId: "a" } },
    { id: "two", type: "table", rows: [["x", "y"], ["1", "2"]] },
  ] }
  await set(prefixFor(target) + "pages", [page])
  await set(prefixFor(source) + "pages", [page])
  localStorage.setItem(prefixFor(source) + "schedules", '[{"prompt":"不应导出"}]')
  const backup = await exportConversations(source)
  expect(backup).not.toMatch(/sk-fake-secret|不应导出|original/)
  const data = JSON.parse(backup)
  expect(data.pages[0].blocks[0].source).toEqual({ threadId: "0", messageId: "a" })
  await importConversations(target, JSON.stringify({ ...data, schedules: [{ prompt: "不应导入" }], directoryHandle: {} }))
  const { threads } = await createChatStorage(target).list()
  const restored = await get(prefixFor(target) + "pages")
  expect(restored).toHaveLength(2)
  expect(restored[1]).toEqual(page)
  expect(restored[0].id).not.toBe(page.id)
  expect(restored[0].blocks[0]).toEqual({ id: "one", type: "paragraph", text: "回答 [已隐藏]",
    source: { threadId: threads[0].remoteId, messageId: "a" } })
  expect(restored[0].blocks[1]).toEqual(page.blocks[1])
  expect(localStorage.getItem(prefixFor(target) + "schedules")).toBeNull()
  expect(await get(prefixFor(target) + "directoryHandle")).toBeUndefined()
  expect(await get(prefixFor("other") + "pages")).toBeUndefined()
})

test("仅页面备份可以恢复，恶意块、无效图片和跨对话引用拒绝整批导入", async () => {
  const page = { id: "one", title: "独立", updated: 100, blocks: [{ id: "b", type: "heading", text: "标题", level: 2 }] }
  const data = { format: "new-api-chat/1", conversations: [], pages: [page] }
  expect(await importConversations("pages-only", JSON.stringify(data))).toBe(0)
  const restored = JSON.parse(await exportConversations("pages-only")).pages[0]
  expect(restored.blocks).toEqual(page.blocks)
  for (const invalid of [
    { type: "script", text: "x" }, { type: "image", image: "https://bad.test/" },
    { type: "image", image: "data:image/png;base64,AAAA" }, { type: "image", image: "data:image/webp;base64,AAAA" },
    { type: "list", items: [1] }, { type: "table", rows: [["a"], ["b", "c"]] },
    { type: "heading", text: "x", level: 7 }, { type: "paragraph", text: "x", source: { threadId: "0", messageId: "q" } },
    { type: "quote", text: "x", source: { threadId: "999", messageId: "a" } },
  ]) {
    const corrupt = { ...data, conversations: [conversation], pages: [{ ...page, blocks: [{ id: "b", ...invalid }] }] }
    await expect(importConversations("pages-only", JSON.stringify(corrupt))).rejects.toThrow()
  }
  expect(JSON.parse(await exportConversations("pages-only"))).toMatchObject({ conversations: [], pages: [restored] })
})

test("运行结果续问往返只保留用户只读标记，不恢复运行参数、写权限或模式", async () => {
  const custom = { runOutput: true, code: "console.log(1)", mode: "code" }
  const messages = [
    { parentId: null, message: { ...user, metadata: { custom } }, runConfig: { custom } },
    { parentId: "q", message: { ...answer, id: "a", metadata: { custom } } },
  ]
  const backup = { format: "new-api-chat/1", conversations: [{ ...conversation, messages }] }
  await importConversations("run-output", JSON.stringify(backup))
  const stored = JSON.parse(await exportConversations("run-output")).conversations[0].messages
  expect(stored[0].message.metadata.custom).toEqual({ runOutput: true })
  expect(stored[0]).not.toHaveProperty("runConfig")
  expect(stored[1].message.metadata.custom).toEqual({})
})

test("选中原始文件时在 Base64 编码前拦下含当前密钥的原件，取消勾选仍可脱敏导出", async () => {
  const { accountId, apiKey } = await login("sk-synthetic-backup-key")
  const { remoteId } = await createChatStorage(accountId).initialize("first")
  const fileId = crypto.randomUUID()
  const raw = "字段 " + apiKey
  const first = { ...user, attachments: [{ ...user.attachments[1], fileId, content: [{ type: "text", text: raw }] }] }
  await set(prefixFor(accountId) + "messages:" + remoteId, JSON.stringify({ ...conversation,
    messages: [{ parentId: null, message: first }, ...conversation.messages.slice(1)] }))
  const original = await files.identify(new Blob([raw], { type: "text/plain" }), "补充.txt")
  vi.spyOn(files, "listOriginals").mockResolvedValue([{ ...original, id: fileId, threads: [remoteId], projects: [] }])
  const read = vi.spyOn(files, "readOriginal").mockResolvedValue(original.blob)
  await expect(exportConversations(accountId, true)).rejects.toThrow("原件包含当前密钥")
  const safe = await exportConversations(accountId, false)
  expect(safe).toContain("字段 [已隐藏]")
  expect(safe).not.toContain(apiKey)
  expect(JSON.parse(safe).originals).toBeUndefined()
  expect(read).toHaveBeenCalledExactlyOnceWith(accountId, fileId)
})

test("换密钥后原件名和纯文本中的旧凭据仍阻止导出，普通二进制不误报", async () => {
  const { accountId } = await login("sk-new-key")
  const { remoteId } = await createChatStorage(accountId).initialize("first")
  const fileId = crypto.randomUUID()
  const first = { ...user, attachments: [{ ...user.attachments[1], fileId }] }
  await set(prefixFor(accountId) + "messages:" + remoteId, JSON.stringify({ ...conversation,
    messages: [{ parentId: null, message: first }, ...conversation.messages.slice(1)] }))
  const list = vi.spyOn(files, "listOriginals")
  const read = vi.spyOn(files, "readOriginal")
  for (const [name, text] of [["sk-original.txt", "内容"], ["安全.txt", "Bearer old-secret"],
    ["替代字符.txt", "合法文本 \uFFFD Bearer synthetic-old"],
    ["旧记录.txt", "https://a.test/?access_token=old"], ["字典.txt", '{"password":"old"}']]) {
    const original = await files.identify(new Blob([text], { type: "text/plain" }), name)
    list.mockResolvedValue([{ ...original, id: fileId, threads: [remoteId], projects: [] }])
    read.mockResolvedValue(original.blob)
    await expect(exportConversations(accountId, true)).rejects.toThrow("凭据")
    expect(await original.blob.text()).toBe(text)
  }
  const binary = new Blob(["\x00sk-123456\x00"], { type: "application/octet-stream" })
  const original = await files.identify(binary, "记录.bin")
  list.mockResolvedValue([{ ...original, id: fileId, threads: [remoteId], projects: [] }])
  read.mockResolvedValue(original.blob)
  const { originals } = JSON.parse(await exportConversations(accountId, true))
  expect(originals[0].sha256).toBe(original.sha256)
  expect(originals[0].data).toContain(btoa(await binary.text()))

  const raw = new Blob([new Uint8Array([0xff]), "Bearer random"], { type: "application/octet-stream" })
  const opaque = await files.identify(raw, "数据.bin")
  list.mockResolvedValue([{ ...opaque, id: fileId, threads: [remoteId], projects: [] }])
  read.mockResolvedValue(raw)
  const backup = JSON.parse(await exportConversations(accountId, true))
  expect(backup.originals[0].data).toContain(btoa("\xffBearer random"))
  expect(backup.originals[0].sha256).toBe(opaque.sha256)
  const secret = new Blob(["\x00sk-new-key\x00"], { type: "application/octet-stream" })
  const privateFile = await files.identify(secret, "数据.bin")
  list.mockResolvedValue([{ ...privateFile, id: fileId, threads: [remoteId], projects: [] }])
  read.mockResolvedValue(secret)
  await expect(exportConversations(accountId, true)).rejects.toThrow("原件包含当前密钥")
})

test("成果和附件的文件名命中凭据规则时隐藏名称、保留扩展名，整份备份仍能导入", async () => {
  const account = (await login()).accountId
  const task = (name: string) => ({ type: "data", name: "task", data: { mode: "code", model: "m", started: 1, phase: "completed",
    artifacts: [{ id: "f", version: 1, name, kind: "code" }], steps: [], calls: [], events: [], agents: [] } })
  const file = { id: "f", name: "sk-demo123456.js", messageId: "a", versions: [{ version: 1, text: "1", by: "model", created: 1 }] }
  const source = { ...conversation, artifacts: [file, { ...file, id: "g", name: "sk-other98765.js" }], messages: conversation.messages.map(({ parentId, message }) =>
    ({ parentId, message: message.id === "a" ? { ...message, content: [task(file.name), { type: "text", text: "名称 sk-demo123456.js" }] } : message })) }
  await importConversations(account, JSON.stringify({ format: "new-api-chat/1", conversations: [source] }))
  const saved = await exportConversations(account)
  expect(saved).not.toMatch(/sk-(?:demo|other)/)
  expect(JSON.parse(saved).conversations[0].artifacts.map((item: { name: string }) => item.name).sort()).toEqual(["[已隐藏]-2.js", "[已隐藏].js"])
  await importConversations(account, saved)
  expect((await createChatStorage(account).list()).threads).toHaveLength(2)
})

test("SVG 备份往返保留清理后的画面和生成参数，不恢复中继编号或任意字段", async () => {
  const unsafe = '<svg xmlns="http://www.w3.org/2000/svg"><script>bad</script><path d="M0 0"/></svg>'
  const part = { type: "image", image: "data:image/svg+xml;base64," + btoa(unsafe), providerMetadata: {
    newchat: { model: "art", prompt: "花 sk-abc123", format: "svg", refs: ["img1"], job: "old-id", other: "bad" },
  } }
  const data = JSON.stringify({ format: "new-api-chat/1", conversations: [{ ...conversation, messages: [
    conversation.messages[0], { parentId: "q", message: { ...answer, id: "a", content: [part] } },
  ] }] })
  await importConversations("svg-1", data)
  const backup = await exportConversations("svg-1")
  const restored = JSON.parse(backup).conversations[0].messages[1].message.content[0]
  expect(atob(restored.image.split(",")[1])).not.toContain("bad")
  expect(restored.providerMetadata.newchat).toEqual({ model: "art", prompt: "花 [已隐藏]", format: "svg", refs: ["img1"] })
  await importConversations("svg-2", backup)
  expect(JSON.parse(await exportConversations("svg-2")).conversations[0].messages[1].message.content[0]).toEqual(restored)
})
