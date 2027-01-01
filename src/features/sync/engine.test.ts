import { get, set } from "idb-keyval"
import { beforeEach, expect, test, vi } from "vitest"
import { saveArtifact } from "@/features/artifacts/store"
import { identify, listArtifacts, listOriginals, withFiles } from "@/lib/files"
import * as files from "@/lib/files"
import { readProjects, type Project } from "@/lib/projects"
import { chatStore, createChatStorage, prefixFor } from "@/lib/storage"
import { davDrive } from "@/test/dav"
import { login } from "@/test/chat"
import { createVault, type Keys } from "./crypto"
import { forgetConfig, readConfig, saveConfig, setOriginals } from "./config"
import { synchronize, type Result } from "./engine"

const url = "https://pan.example.test/dav"
let drive: ReturnType<typeof davDrive>
let keys: Keys
let vault: string
let clock = Date.UTC(2026, 0, 1)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: clock += 1000 * 60_000 })
  drive = davDrive()
  vi.stubGlobal("fetch", drive.fetch(url + "/"))
  const created = await createVault("同步密码")
  keys = created.keys
  vault = created.vault.id
  for (const folder of ["NewChat-ui", "NewChat-ui/devices", "NewChat-ui/objects"]) drive.folders.add(folder)
  drive.files.set("NewChat-ui/vault.json", { body: new TextEncoder().encode(JSON.stringify(created.vault)), tag: "v" })
})

// 每个账号当作一台设备，本机记录互不相干。
let number = 0
async function device() {
  const account = "device-" + ++number
  await saveConfig(account, { kind: "webdav", drive: { url, user: "student", password: "app-password" }, vault, keys })
  const sync = async (options: { dirty?: Set<string>; busy?: Set<string> } = {}): Promise<Result> => {
    vi.setSystemTime(clock += 60_000)
    return synchronize(account, { config: (await readConfig(account))!, signal: new AbortController().signal, dirty: options.dirty,
      busy: async () => options.busy ?? new Set(), progress() {} })
  }
  const messagesKey = (id: string) => prefixFor(account) + "messages:" + id
  return {
    account, sync, storage: createChatStorage(account),
    async thread(id: string) {
      const raw = await get<string>(messagesKey(id), chatStore)
      return raw && JSON.parse(raw) as { headId: string; messages: { parentId: string | null; message: Record<string, any> }[] }
    },
    async ids(id: string) { return (await this.thread(id) || undefined)?.messages.map(item => item.message.id) },
    async titles() { return (await this.storage.list()).threads.map(item => item.title).sort() },
    /** 像运行时那样追加一问一答。 */
    async say(id: string, name: string, parent: string | null = null, extra: object = {}, long = "") {
      const repo = await this.thread(id) || { headId: "", messages: [] }
      if (!repo.messages.length) await this.storage.initialize(id)
      const at = (shift: number) => new Date(clock + shift).toISOString()
      repo.messages.push(
        { parentId: parent, message: { id: "q-" + name, role: "user", createdAt: at(0), metadata: { custom: {} }, attachments: [], content: [{ type: "text", text: "问" + name }], ...extra } },
        { parentId: "q-" + name, message: { id: "a-" + name, role: "assistant", createdAt: at(1), metadata: { custom: { model: "只在本机" } }, status: { type: "complete", reason: "stop" }, content: [{ type: "text", text: "答" + name + long }] } })
      repo.headId = "a-" + name
      clock += 1000
      await set(messagesKey(id), JSON.stringify(repo), chatStore)
    },
    async put(name: string, value: unknown) { await set(prefixFor(account) + name, value, chatStore) },
    async read<T>(name: string) { return get<T>(prefixFor(account) + name, chatStore) },
  }
}
type Device = Awaited<ReturnType<typeof device>>
async function settle(...devices: Device[]) {
  for (let i = 0; i < 2; i++) for (const item of devices) await item.sync()
}

test("一台设备的对话、标题、置顶和归档出现在另一台，图片只传一次，接着聊不重传", async () => {
  const [a, b] = [await device(), await device()]
  const image = "data:image/png;base64," + "iVBORw0KGgoA".repeat(5000)
  const attachments = [{ id: "pic", type: "image", name: "图.png", contentType: "image/png", content: [{ type: "image", image }] }]
  await a.say("t1", "一", null, { attachments })
  await a.storage.rename("t1", "第一段")
  await a.storage.updateCustom("t1", { pinned: 5, unread: true })
  await a.say("t2", "二")
  await a.storage.rename("t2", "第二段")
  await a.storage.archive("t2")
  await a.sync()
  expect((await b.sync()).threads.sort()).toEqual(["t1", "t2"])
  expect(await b.ids("t1")).toEqual(["q-一", "a-一"])
  expect((await b.thread("t1") || undefined)?.messages[0].message.attachments[0].content[0].image).toBe(image)
  const { threads } = await b.storage.list()
  expect(threads.map(({ title, status }) => [title, status]).sort()).toEqual([["第一段", "regular"], ["第二段", "archived"]].sort())
  expect(threads.find(item => item.remoteId === "t1")!.custom).toMatchObject({ pinned: 5 })
  expect(threads.find(item => item.remoteId === "t1")!.custom).not.toHaveProperty("unread")

  drive.requests.length = 0
  await b.say("t1", "三", "a-一")
  await b.sync({ dirty: new Set(["t1"]) })
  await a.sync({ dirty: new Set() })
  expect(await a.ids("t1")).toEqual(["q-一", "a-一", "q-三", "a-三"])
  expect((await a.thread("t1") || undefined)?.headId).toBe("a-三")
  // 本机原有的消息保持原样，包括不参与同步的信息。
  expect((await a.thread("t1") || undefined)?.messages[1].message.metadata.custom.model).toBe("只在本机")
  const sent = drive.requests.filter(item => item.method === "PUT").reduce((total, item) => total + item.size, 0)
  expect(sent).toBeLessThan(4000)
})

test("没有变化时只查看，不写入。同步自己写入的内容不会来回触发", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  drive.requests.length = 0
  await settle(a, b)
  expect(drive.requests.filter(item => item.method !== "GET" && item.method !== "PROPFIND")).toEqual([])
  expect(drive.requests.filter(item => item.path.includes("objects"))).toEqual([])
})

test("两台设备在同一对话各问一句，两句都保留为分支", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  await a.say("t1", "甲", "a-一")
  await b.say("t1", "乙", "a-一")
  await settle(a, b)
  const expected = ["q-一", "a-一", "q-甲", "a-甲", "q-乙", "a-乙"]
  expect([await a.ids("t1"), await b.ids("t1")]).toEqual([expected, expected])
  expect([await a.thread("t1"), await b.thread("t1")].map(repo => repo && repo.headId)).toEqual(["a-乙", "a-乙"])
})

test("标题和置顶分别取较晚的修改", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  await a.storage.rename("t1", "甲改的标题")
  await a.sync()
  await b.storage.updateCustom("t1", { pinned: 9 })
  await settle(b, a)
  for (const item of [a, b]) expect((await item.storage.list()).threads[0]).toMatchObject({ title: "甲改的标题", custom: { pinned: 9 } })
})

test("一边删除另一边没动就删除，另一边又聊过就保留", async () => {
  const [a, b] = [await device(), await device()]
  for (const id of ["t1", "t2"]) {
    await a.say(id, id)
    await a.storage.rename(id, id)
  }
  await settle(a, b)
  await a.storage.delete("t1")
  await a.storage.delete("t2")
  await b.say("t2", "又聊", "a-t2")
  await settle(a, b)
  await a.sync()
  expect([await a.titles(), await b.titles()]).toEqual([["t2"], ["t2"]])
  expect(await a.ids("t2")).toEqual(["q-t2", "a-t2", "q-又聊", "a-又聊"])
})

test("项目、页面和记忆两边都改了，用较晚的，另一份存为冲突副本，只存一份", async () => {
  const [a, b] = [await device(), await device()]
  const project = (name: string): Project => ({ id: "p1", name, instructions: name + "的要求", files: [] })
  const page = (title: string, updated: number) => ({ id: "g1", title, updated, blocks: [{ id: "b1", type: "paragraph", text: title }] })
  const memory = (text: string) => ({ id: "m1", text, created: 5, source: "t1" })
  await a.put("projects", [project("原")])
  await a.put("pages", [page("原", clock)])
  await a.put("memories", [memory("原")])
  await settle(a, b)
  expect((await readProjects(b.account))[0]).toMatchObject(project("原"))
  await a.put("projects", [project("甲")])
  await a.put("pages", [page("甲", clock + 1)])
  await a.put("memories", [memory("甲")])
  await a.sync()
  await b.put("projects", [project("乙")])
  await b.put("pages", [page("乙", clock + 2)])
  await b.put("memories", [memory("乙")])
  await settle(b, a)
  await b.sync()
  for (const item of [a, b]) {
    expect((await readProjects(item.account)).map(p => p.name).sort()).toEqual(["乙", "甲（冲突副本）"].sort())
    expect((await item.read<{ title: string }[]>("pages"))!.map(p => p.title).sort()).toEqual(["乙", "甲（冲突副本）"].sort())
    expect((await item.read<{ text: string }[]>("memories"))!.map(p => p.text).sort()).toEqual(["乙", "甲"].sort())
  }
  await a.put("projects", [])
  await settle(a, b)
  expect(await readProjects(b.account)).toEqual([])
})

test("网盘里没有明文、文件名、密钥和网盘账号，密钥在内容里也隐藏", async () => {
  await login("sk-sync-secret-key")
  const a = await device()
  await a.say("t1", "很特别的问题 sk-sync-secret-key", null)
  await a.storage.rename("t1", "很特别的标题")
  await a.sync()
  const all = [...drive.files].map(([name, { body }]) => name + new TextDecoder("latin1").decode(body)).join()
  const plain = new TextDecoder("latin1").decode(new TextEncoder().encode("很特别"))
  for (const text of ["很特别", plain, "sk-sync-secret-key", "student", "app-password", "t1", "messages"]) expect(all).not.toContain(text)
  const b = await device()
  await b.sync()
  expect(JSON.stringify(await b.thread("t1"))).toContain("很特别的问题 [已隐藏]")
})

test("正在生成的对话等结束再合并，没写完的回答不上传", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  await b.say("t1", "乙", "a-一")
  await b.sync()
  const repo = await a.thread("t1")
  if (!repo) throw new Error()
  repo.messages.push({ parentId: "a-一", message: { id: "q-甲", role: "user", createdAt: new Date(clock).toISOString(), metadata: { custom: {} }, attachments: [], content: [{ type: "text", text: "问甲" }] } },
    { parentId: "q-甲", message: { id: "a-甲", role: "assistant", createdAt: new Date(clock).toISOString(), metadata: { custom: {} }, status: { type: "running" }, content: [{ type: "text", text: "写到一" }] } })
  await a.put("messages:t1", JSON.stringify({ ...repo, headId: "a-甲" }))
  expect((await a.sync({ busy: new Set(["t1"]) })).retry).toEqual(["t1"])
  expect(await a.ids("t1")).toHaveLength(4)
  // 生成还没结束但已经不忙（例如刚关掉页面）时合并，未写完的那条只留在本机。
  await a.sync()
  expect(await a.ids("t1")).toEqual(["q-一", "a-一", "q-乙", "a-乙", "q-甲", "a-甲"])
  expect((await a.thread("t1") || undefined)?.headId).toBe("a-甲")
  await b.sync()
  expect(await b.ids("t1")).not.toContain("a-甲")
  expect(await b.ids("t1")).toContain("q-甲")
})

test("中途断网、网盘空间不足或繁忙时本机记录不变，恢复后接着传", async () => {
  const [a, b] = [await device(), await device()]
  for (let i = 0; i < 5; i++) await a.say("t" + i, String(i), null, {}, "长".repeat(40_000) + i)
  const before = await a.thread("t3")
  let puts = 0
  for (const status of [507, 503, 429]) {
    drive.refuse(method => method === "PUT" && ++puts % 3 === 0 ? status : undefined)
    await expect(a.sync()).rejects.toMatchObject({ problem: status === 507 ? "space" : "busy", status, wait: 5 })
    expect(await a.thread("t3")).toEqual(before)
  }
  drive.refuse()
  const sent = drive.requests.length
  await a.sync()
  expect(drive.requests.slice(sent).filter(item => item.method === "PUT").length).toBeLessThan(5)
  await b.sync()
  expect((await b.titles()).length).toBe(5)
  drive.refuse(() => 401)
  await expect(a.sync()).rejects.toMatchObject({ problem: "account" })
})

test("单条记录损坏时跳过并说明，其余照常同步", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await a.sync()
  await a.say("t2", "二")
  await a.sync()
  const objects = [...drive.files.keys()].filter(name => name.includes("objects"))
  drive.files.get(objects[0])!.body.fill(0)
  const result = await b.sync()
  expect(result.skipped).toBe(1)
  expect(result.threads).toHaveLength(1)
  await a.put("messages:t1", JSON.stringify({ headId: null, messages: [{ parentId: null, message: { id: 1 } }] }))
  expect((await a.sync()).skipped).toBe(1)
  expect(await b.ids("t2")).toHaveLength(2)
})

test("同步数据被删除或重新创建时停下，不把本机记录当成已删除", async () => {
  const a = await device()
  await a.say("t1", "一")
  await a.sync()
  const other = await createVault("另一个密码")
  drive.files.set("NewChat-ui/vault.json", { body: new TextEncoder().encode(JSON.stringify(other.vault)), tag: "w" })
  await expect(a.sync()).rejects.toMatchObject({ reason: "replaced" })
  drive.files.delete("NewChat-ui/vault.json")
  await expect(a.sync()).rejects.toMatchObject({ reason: "missing" })
  expect(await a.ids("t1")).toHaveLength(2)
})

test("会话列表被旧内容覆盖时补回来，正在删除的不补", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  await b.put("threads", "[]")
  await settle(b, a)
  expect([await a.titles(), await b.titles()].map(list => list.length)).toEqual([1, 1])
  await b.put("threads", "[]")
  await b.put("pending-thread-deletions", JSON.stringify([{ remoteId: "t1", keys: [] }]))
  await settle(b, a)
  expect(await a.titles()).toEqual([])
})

test("成果的全部版本一起同步，对话删除时一起删除", async () => {
  const session = await login("sk-artifact")
  const b = await device()
  await saveConfig(session.accountId, { kind: "webdav", drive: { url, user: "student", password: "app-password" }, vault, keys })
  const a = { ...await device(), account: session.accountId }
  const scope = { account: session.accountId, threadId: "t1" }
  const storage = createChatStorage(session.accountId)
  await storage.initialize("t1")
  const created = new Date(clock).toISOString()
  await set(prefixFor(a.account) + "messages:t1", JSON.stringify({ headId: "a1", messages: [
    { parentId: null, message: { id: "q1", role: "user", createdAt: created, metadata: { custom: {} }, attachments: [], content: [{ type: "text", text: "写" }] } },
    { parentId: "q1", message: { id: "a1", role: "assistant", createdAt: created, metadata: { custom: {} }, status: { type: "complete" }, content: [{ type: "text", text: "好" }] } },
  ] }), chatStore)
  const file = await saveArtifact(scope, { text: "一", by: "model", name: "报告.md", messageId: "a1" })
  const run = async () => synchronize(a.account, { config: (await readConfig(a.account))!, signal: new AbortController().signal, busy: async () => new Set(), progress() {} })
  await run()
  await saveArtifact(scope, { id: file.id, base: 1, text: "二", by: "user" })
  await synchronize(a.account, { config: (await readConfig(a.account))!, signal: new AbortController().signal, dirty: new Set(), busy: async () => new Set(), progress() {} })
  await b.sync()
  expect(await listArtifacts(b.account)).toMatchObject([{ id: file.id, name: "报告.md", version: 2, threadId: "t1" }])
  await storage.delete("t1")
  await run()
  await b.sync()
  expect([await b.titles(), await listArtifacts(b.account)]).toEqual([[], []])
})

test("原始文件默认不传，打开后两台都有，关掉后本机的仍保留", async () => {
  const [a, b] = [await device(), await device()]
  const original = await identify(new Blob(["原件的内容"], { type: "text/plain" }), "资料.txt", 5)
  // 模拟的数据库存不了 Blob，读取时直接给出原件。
  vi.spyOn(files, "readOriginal").mockResolvedValue(original.blob)
  const fileId = await withFiles(a.account, directory => directory.add(original))
  await a.say("t1", "一", null, { attachments: [{ id: "doc", type: "document", name: "资料.txt", contentType: "text/plain", fileId, content: [{ type: "text", text: "原件的内容" }] }] })
  await withFiles(a.account, directory => directory.sync("threads", "t1", [{ fileId }]))
  await settle(a, b)
  const attachment = async (item: Device) => (await item.thread("t1") || undefined)?.messages[0].message.attachments[0]
  expect(await listOriginals(b.account)).toEqual([])
  expect((await attachment(b))).not.toHaveProperty("fileId")
  await setOriginals(a.account, true)
  await settle(a, b)
  const [saved] = await listOriginals(b.account)
  expect(saved).toMatchObject({ name: "资料.txt", sha256: original.sha256, threads: ["t1"] })
  expect((await attachment(b)).fileId).toBe(saved.id)
  expect((await attachment(a)).fileId).toBe(fileId)
  await setOriginals(b.account, false)
  await settle(b, a)
  expect([await listOriginals(a.account), await listOriginals(b.account)].map(list => list.length)).toEqual([1, 1])
  expect((await attachment(a)).fileId).toBe(fileId)
})

test("不再引用的文件七天后清理，一年没同步的设备和删除记录一起清理", async () => {
  const [a, b] = [await device(), await device()]
  await a.say("t1", "一")
  await settle(a, b)
  const first = [...drive.files.keys()].filter(name => name.includes("objects"))
  await a.say("t1", "二", "a-一")
  await settle(a, b)
  expect([...drive.files.keys()]).toEqual(expect.arrayContaining(first))
  clock += 8 * 24 * 60 * 60_000
  await settle(a, b)
  expect([...drive.files.keys()].filter(name => first.includes(name))).toEqual([])
  const c = await device()
  await c.sync()
  expect(await c.ids("t1")).toHaveLength(4)
  await a.storage.delete("t1")
  await a.sync()
  clock += 366 * 24 * 60 * 60_000
  await a.say("t9", "九")
  await a.sync()
  expect([...drive.files.keys()].filter(name => name.includes("devices"))).toHaveLength(1)
})

test("停用后正在进行的同步不再写回状态", async () => {
  const a = await device()
  await a.say("t1", "一")
  const running = a.sync()
  await forgetConfig(a.account)
  await expect(running).rejects.toMatchObject({ reason: "stopped" })
  expect(await readConfig(a.account)).toBeUndefined()
  expect(await a.ids("t1")).toHaveLength(2)
})
