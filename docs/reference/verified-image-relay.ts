// 图片中继。只在内存里暂存正在生成和等待取走的图片，不写磁盘，不记录请求内容。
import { createHash } from "node:crypto"
import { createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"

const MB = 1024 * 1024
export const defaults = {
  wait: 25_000,          // 单次查询最多等多久。短于常见代理的 60 秒超时。
  timeout: 10 * 60_000,  // 单张图片的生成时限。
  keep: 10 * 60_000,     // 生成完成后没人来取时的保留时间。
  body: 100 * MB,        // 单次请求或单个结果的大小上限。
  total: 512 * MB,       // 全部任务占用内存的上限。
  jobs: 200,             // 全部任务数。
  perKey: 6,             // 同一密钥的任务数。
}
type Job = {
  owner: string; size: number; done: Promise<void>; settle: () => void; removed?: boolean
  request?: ClientRequest; timer?: NodeJS.Timeout; status?: number; type?: string; body?: Buffer
}
const paths = ["/v1/images/generations", "/v1/images/edits"]
const route = /^\/relay\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/v1\/images\/(?:generations|edits))?$/

export function createRelay(upstream: string, options: Partial<typeof defaults> = {}) {
  const limit = { ...defaults, ...options }
  const base = new URL(upstream)
  const root = base.pathname.replace(/\/+$/, "")
  const jobs = new Map<string, Job>()
  let used = 0

  function remove(id: string, job: Job) {
    if (jobs.get(id) !== job) return
    jobs.delete(id)
    job.removed = true
    used -= job.size
    clearTimeout(job.timer)
    job.request?.destroy()
    job.settle()
  }

  async function read(stream: IncomingMessage, job: Job) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (job.removed) throw new Error("removed")
      size += chunk.length
      job.size += chunk.length
      used += chunk.length
      if (size > limit.body || used > limit.total) throw new Error("too large")
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  function finish(id: string, job: Job, status: number, type: string, body: Buffer) {
    if (job.removed || job.status) return
    clearTimeout(job.timer)
    Object.assign(job, { status, type, body, request: undefined })
    used += body.length - job.size
    job.size = body.length
    job.timer = setTimeout(() => remove(id, job), limit.keep)
    job.settle()
  }
  const fail = (id: string, job: Job, status: number, message: string) =>
    finish(id, job, status, "application/json", Buffer.from(JSON.stringify({ error: { message } })))

  function start(id: string, job: Job, path: string, headers: Record<string, string>, body: Buffer) {
    // 自带的 fetch 等响应头最多 5 分钟，慢图会被中断，所以直接用 http 模块。它也不跟随重定向，密钥不会发往别处。
    const send = base.protocol === "https:" ? httpsRequest : httpRequest
    const length = body.length
    const request = send(base, { method: "POST", path: root + path, headers: { ...headers, "content-length": length } }, response => {
      job.size -= length
      used -= length
      read(response, job).then(
        data => finish(id, job, response.statusCode!, response.headers["content-type"] ?? "application/json", data),
        () => { response.destroy(); fail(id, job, 502, "图像接口的响应中断或过大。") },
      )
    })
    job.request = request
    request.on("error", () => fail(id, job, 502, "中继无法连接图像接口。"))
    job.timer = setTimeout(() => {
      fail(id, job, 504, "图像生成超过 10 分钟，已停止等待。渠道可能仍会计费。")
      request.destroy()
    }, limit.timeout)
    request.end(body)
  }

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, state: string, headers: Record<string, string> = {}, body?: Buffer) => {
      if (res.destroyed) return
      res.writeHead(status, { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-relay": state, ...headers }).end(body)
    }
    const [, id, path] = route.exec(req.url!) ?? []
    const key = req.headers.authorization
    if (!id || !key?.startsWith("Bearer ")) return reply(404, "none")
    const owner = createHash("sha256").update(key).digest("hex")
    const job = jobs.get(id)
    // 编号存在但密钥不同，与编号不存在的回答一样。
    if (job && job.owner !== owner) return reply(404, "none")

    if (req.method === "POST" && paths.includes(path)) {
      if (job) {
        req.resume()
        return reply(202, "pending")
      }
      const mine = [...jobs.values()].filter(item => item.owner === owner).length
      if (used >= limit.total || jobs.size >= limit.jobs || mine >= limit.perKey) return reply(503, "refused", { connection: "close" })
      let settle = () => {}
      const done = new Promise<void>(resolve => { settle = resolve })
      const created: Job = { owner, size: 0, done, settle }
      jobs.set(id, created)
      let body: Buffer
      try {
        body = await read(req, created)
      } catch {
        // 没收全就不会向上游请求。删掉编号后，浏览器可用原编号重新提交。
        remove(id, created)
        return reply(413, "refused", { connection: "close" })
      }
      if (created.removed) return reply(404, "none")
      const forwarded = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ")
      start(id, created, path, {
        authorization: key, "content-type": req.headers["content-type"] ?? "application/json", "x-forwarded-for": forwarded,
      }, body)
      return reply(202, "pending")
    }
    if (!job || path) return reply(404, "none")
    if (req.method === "DELETE") {
      remove(id, job)
      return reply(204, "removed")
    }
    if (req.method !== "GET") return reply(405, "none")
    if (!job.status) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([job.done, new Promise(resolve => { timer = setTimeout(resolve, limit.wait) }), new Promise(resolve => res.once("close", resolve))])
      clearTimeout(timer)
    }
    if (job.removed) return reply(404, "none")
    if (!job.status) return reply(202, "pending")
    // 取走后仍保留，浏览器存好并发送 DELETE 才删除。
    reply(200, "done", { "content-type": job.type!, "x-relay-status": String(job.status) }, job.body)
  }

  return {
    /** 返回 false 表示不是中继的地址，交给静态站点处理。 */
    handle(req: IncomingMessage, res: ServerResponse) {
      if (!req.url?.startsWith("/relay/")) return false
      void answer(req, res).catch(() => { res.destroy() })
      return true
    },
    usage: () => ({ jobs: jobs.size, bytes: used }),
  }
}

/** 中继占用对外端口，其余请求原样转给只监听本机的静态服务。 */
export function serveWithRelay(upstream: string, site: string, port: number, options?: Partial<typeof defaults>) {
  const relay = createRelay(upstream, options)
  return createServer((req, res) => {
    if (relay.handle(req, res)) return
    const forward = httpRequest(site, { method: req.method, path: req.url, headers: req.headers }, answer => {
      res.writeHead(answer.statusCode!, answer.headers)
      answer.pipe(res)
    })
    forward.on("error", () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end() })
    req.pipe(forward)
  }).listen(port)
}
