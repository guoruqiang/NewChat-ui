import { expect, test, vi } from "vitest"
import { davDrive } from "@/test/dav"
import { openDrive, type DavError } from "./dav"
import { connect, driveUrl } from "./setup"

const signal = new AbortController().signal
const reply = (response: Response) => vi.stubGlobal("fetch", vi.fn(async () => response))
const failure = (job: Promise<unknown>) => job.then(() => undefined, (error: DavError) => ({ problem: error.problem, status: error.status, message: error.message, wait: error.wait }))

test("直连时请求用户的地址，转发时只带服务编号，中文账号按 UTF-8 编码", async () => {
  const fetch = vi.fn(async (..._args: [string, RequestInit]) => new Response(null, { status: 201 }))
  vi.stubGlobal("fetch", fetch)
  await openDrive({ url: "https://dav.example.test/dav/", user: "小麦", password: "密:码" }, signal).put("a", "x")
  await openDrive({ server: "jianguoyun", user: "u", password: "p" }, signal).put("a", "x")
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://dav.example.test/dav/NewChat-ui/a", "/backend/dav/jianguoyun/NewChat-ui/a"])
  const { headers, credentials, redirect } = fetch.mock.calls[0][1]
  const account = (headers as Record<string, string>).Authorization.slice("Basic ".length)
  expect(new TextDecoder().decode(Uint8Array.from(atob(account), c => c.charCodeAt(0)))).toBe("小麦:密:码")
  expect({ credentials, redirect }).toEqual({ credentials: "omit", redirect: "manual" })
})

test("失败时给出原因，网盘返回的网页内容不带出来，本站后端的说明保留", async () => {
  const files = openDrive({ server: "jianguoyun", user: "u", password: "p" }, signal)
  reply(new Response("<html>拒绝</html>", { status: 401 }))
  expect(await failure(files.get("a"))).toEqual({ problem: "account", status: 401, message: "", wait: undefined })
  reply(new Response("", { status: 503, headers: { "retry-after": "120" } }))
  expect(await failure(files.get("a"))).toMatchObject({ problem: "busy", wait: 120 })
  reply(new Response(null, { status: 302, headers: { location: "https://other.example.test" } }))
  expect(await failure(files.get("a"))).toMatchObject({ problem: "redirect" })
  reply(new Response(JSON.stringify({ error: { message: "连不上网盘。" } }), { status: 502, headers: { "x-job-state": "missing" } }))
  expect(await failure(files.get("a"))).toMatchObject({ problem: "other", status: 502, message: "连不上网盘。" })
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch") })
  expect(await failure(files.get("a"))).toMatchObject({ problem: "network" })
})

test("列目录时兼容不同网盘的写法，没有版本标记时用修改时间和大小代替", async () => {
  reply(new Response(`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:s="http://ns.example.test">
    <D:response><D:href>/dav/NewChat-ui/devices/</D:href><D:propstat><D:prop/></D:propstat></D:response>
    <D:response><D:href>https://dav.example.test/dav/NewChat-ui/devices/aa</D:href><D:propstat><D:prop><D:getetag>"1"</D:getetag></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/NewChat-ui/devices/bb</D:href><D:propstat><D:prop><D:getlastmodified>Mon</D:getlastmodified><D:getcontentlength>5</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`, { status: 207 }))
  expect(await openDrive({ server: "x", user: "u", password: "p" }, signal).list("devices/")).toEqual([{ name: "aa", tag: '"1"' }, { name: "bb", tag: "Mon 5" }])
})

test("设置时试着新建、读取和删除一个文件，不留下痕迹", async () => {
  const drive = davDrive("u", "p")
  vi.stubGlobal("fetch", drive.fetch("https://dav.example.test/"))
  expect(await connect({ url: "https://dav.example.test/", user: "u", password: "p" }, signal)).toBeUndefined()
  expect([[...drive.files], [...drive.folders]]).toEqual([[], ["", "NewChat-ui"]])
  expect(drive.requests.map(({ method }) => method)).toEqual(["MKCOL", "PUT", "GET", "DELETE", "GET"])
})

test("只接受完整的 https 地址，账号不能写在地址里", () => {
  expect(driveUrl(" https://dav.example.test/dav/ ")).toBe("https://dav.example.test/dav/")
  for (const value of ["http://dav.example.test", "dav.example.test", "https://u:p@dav.example.test", "https://dav.example.test/?a=1", ""]) {
    expect(driveUrl(value)).toBeUndefined()
  }
})
