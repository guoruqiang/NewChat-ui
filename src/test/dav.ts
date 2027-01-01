// 内存里的 WebDAV 网盘，单元测试和浏览器测试共用。只实现同步用到的方法，规则与常见网盘一致。
export type DavReply = { status: number; headers: Record<string, string>; body?: Uint8Array | string }

export function davDrive(user = "student", password = "app-password") {
  const files = new Map<string, { body: Uint8Array; tag: string }>()
  const folders = new Set([""])
  const requests: { method: string; path: string; headers: Record<string, string>; size: number }[] = []
  const account = "Basic " + btoa(user + ":" + password)
  let count = 0
  /** 返回状态码时，这次请求直接按它回答。 */
  let refuse: ((method: string, path: string) => number | undefined) | undefined
  const parent = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""

  /** path 是网盘根目录之后的部分，开头不带斜杠。 */
  function handle(method: string, url: string, headers: Record<string, string>, body = new Uint8Array()): DavReply {
    const path = url.replace(/\/$/, "")
    requests.push({ method, path, headers, size: body.length })
    const status = refuse?.(method, path)
    if (status) return { status, headers: { "www-authenticate": "Basic", "retry-after": "5" }, body: "<html>网盘的说明</html>" }
    if (headers.authorization !== account) return { status: 401, headers: { "www-authenticate": "Basic" } }
    if (method === "MKCOL") {
      if (folders.has(path)) return { status: 405, headers: {} }
      if (!folders.has(parent(path))) return { status: 409, headers: {} }
      folders.add(path)
      return { status: 201, headers: {} }
    }
    if (method === "PUT") {
      if (!folders.has(parent(path))) return { status: 409, headers: {} }
      files.set(path, { body: new Uint8Array(body), tag: `"${++count}"` })
      return { status: 201, headers: {} }
    }
    if (method === "GET") {
      const file = files.get(path)
      return file ? { status: 200, headers: { etag: file.tag }, body: file.body } : { status: 404, headers: {} }
    }
    if (method === "DELETE") {
      const removed = [...files.keys(), ...folders].filter(name => name === path || name.startsWith(path + "/"))
      for (const name of removed) { files.delete(name); folders.delete(name) }
      return { status: removed.length ? 204 : 404, headers: {} }
    }
    if (method === "PROPFIND") {
      if (!folders.has(path)) return { status: 404, headers: {} }
      const entry = (name: string, tag = "") => `<d:response><d:href>/dav/${name}</d:href><d:propstat><d:prop><d:getetag>${tag}</d:getetag></d:prop></d:propstat></d:response>`
      const items = [...files].filter(([name]) => parent(name) === path).map(([name, { tag }]) => entry(name, tag))
      const inner = [...folders].filter(name => name && parent(name) === path).map(name => entry(name + "/"))
      return { status: 207, headers: {}, body: `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${[entry(path + "/"), ...inner, ...items].join("")}</d:multistatus>` }
    }
    return { status: 405, headers: {} }
  }
  return {
    files, folders, requests, handle,
    refuse(rule?: typeof refuse) { refuse = rule },
    /** 替换全局 fetch。prefix 是请求地址里网盘根目录的部分。 */
    fetch(prefix: string) {
      return async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input)
        if (!url.startsWith(prefix)) throw new Error("请求了其他地址")
        const headers = Object.fromEntries(new Headers(init.headers))
        const body = init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : undefined
        const reply = handle(init.method ?? "GET", url.slice(prefix.length), headers, body)
        return new Response([204, 205, 304].includes(reply.status) ? null : reply.body as BodyInit, reply)
      }
    },
  }
}
