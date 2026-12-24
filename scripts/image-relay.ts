// 图片中继。只在内存里暂存正在生成和等待取走的图片，不写磁盘，不记录请求内容。
import { createHash } from "node:crypto"
import { createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import { totalmem } from "node:os"

const MB = 1024 * 1024
// 容器没有限制内存时，constrainedMemory 可能返回 0 或一个极大的数。
const memory = Math.min(process.constrainedMemory() || Infinity, totalmem())
export const defaults = {
  wait: 25_000,          // 单次查询最多等多久。短于常见代理的 60 秒超时。
  timeout: 10 * 60_000,  // 单张图片的生成时限。
  keep: 60 * 60_000,     // 生成完成后没人来取时的保留时间。
  check: 5_000,          // 确认上游可用的时限。
  recheck: 60_000,       // 上游不可用时，隔多久再确认一次。
  body: 100 * MB,        // 单次请求或单个结果的大小上限。
  total: Math.min(512 * MB, Math.floor(memory / 4)), // 全部任务占用内存的上限。
  jobs: 200,             // 全部任务数。
  perKey: 16,            // 同一密钥的任务数，含等待取走的。
}
type Job = {
  owner: string; size: number; removed?: boolean; request?: ClientRequest; timer?: NodeJS.Timeout
  // ready 是可以交给浏览器的字节数。事件流按完整事件推进，其他响应在结束时一次推进。
  parts: Buffer[]; length: number; ready: number; ended?: boolean; refused?: boolean
  status?: number; type: string; waiting: Set<() => void>
}
const paths = ["/v1/images/generations", "/v1/images/edits"]
const route = /^\/relay\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:(\/v1\/images\/(?:generations|edits))|\?from=(\d{1,12}))?$/

export function createRelay(upstream: string, options: Partial<typeof defaults> = {}) {
  const limit = { ...defaults, ...options }
  const base = new URL(upstream)
  const root = base.pathname.replace(/\/+$/, "")
  const send = base.protocol === "https:" ? httpsRequest : httpRequest
  const jobs = new Map<string, Job>()
  let used = 0
  let checked: { ok: Promise<boolean>; at: number } | undefined

  // 地址填错时（例如容器里的 localhost 是容器自己），由浏览器直连，不能让原本能用的生图失败。
  // 不带密钥查询模型列表。任何兼容服务都会回答 JSON，静态站点只会回答网页。
  function available() {
    if (!checked || checked.at && Date.now() - checked.at > limit.recheck) {
      const current: { ok: Promise<boolean>; at: number } = checked = { at: 0, ok: new Promise(resolve => {
        const request = send(base, { path: root + "/v1/models", agent: false, timeout: limit.check }, response => {
          response.resume()
          resolve(/\bjson\b/i.test(response.headers["content-type"] ?? ""))
        })
        request.on("timeout", () => request.destroy())
        request.on("error", () => resolve(false))
        request.end()
      }) }
      void current.ok.then(ok => { if (!ok) current.at = Date.now() })
    }
    return checked.ok
  }

  function wake(job: Job) {
    for (const resume of job.waiting) resume()
    job.waiting.clear()
  }

  function remove(id: string, job: Job) {
    if (jobs.get(id) !== job) return
    jobs.delete(id)
    job.removed = true
    used -= job.size
    clearTimeout(job.timer)
    job.request?.destroy()
    wake(job)
  }

  function resize(job: Job, size: number) {
    used += size - job.size
    job.size = size
  }

  function finish(id: string, job: Job) {
    clearTimeout(job.timer)
    job.request = undefined
    job.ended = true
    job.ready = job.length
    resize(job, job.length)
    job.timer = setTimeout(() => remove(id, job), limit.keep)
    wake(job)
  }

  function fail(id: string, job: Job, status: number, message: string) {
    if (job.removed || job.ended) return
    const error = JSON.stringify({ error: { message } })
    if (job.ready) {
      // 已经交出一部分事件，状态码不能再改。去掉不完整的事件，补一条错误。
      const sent = Buffer.concat(job.parts).subarray(0, job.ready)
      job.parts = [sent, Buffer.from("data: " + error + "\n\n")]
    } else {
      job.parts = [Buffer.from(error)]
      job.status = status
      job.type = "application/json"
    }
    job.length = job.parts.reduce((sum, part) => sum + part.length, 0)
    finish(id, job)
  }

  async function receive(id: string, job: Job, response: IncomingMessage) {
    job.status = response.statusCode
    job.type = response.headers["content-type"] ?? "application/json"
    const stream = /^text\/event-stream\b/i.test(job.type)
    let tail = Buffer.alloc(0)
    for await (const chunk of response as AsyncIterable<Buffer>) {
      if (job.removed || job.ended) return
      resize(job, job.size + chunk.length)
      if (job.length + chunk.length > limit.body || used > limit.total) throw new Error("too large")
      job.parts.push(chunk)
      if (stream) {
        // 空行表示一个事件结束。分隔符可能跨包，带上前一包的最后 3 个字节一起找。
        const text = Buffer.concat([tail, chunk])
        const unix = text.lastIndexOf("\n\n")
        const dos = text.lastIndexOf("\r\n\r\n")
        const end = Math.max(unix < 0 ? 0 : unix + 2, dos < 0 ? 0 : dos + 4)
        if (end) {
          job.ready = Math.max(job.ready, job.length - tail.length + end)
          wake(job)
        }
        tail = text.subarray(-3)
      }
      job.length += chunk.length
    }
    if (!job.removed && !job.ended) finish(id, job)
  }

  function start(id: string, job: Job, path: string, headers: Record<string, string>, body: Buffer) {
    // 自带的 fetch 等响应头最多 5 分钟，慢图会被中断，所以直接用 http 模块。它也不跟随重定向，密钥不会发往别处。
    // 每次新建连接。复用的空闲连接可能刚好被上游关闭，分不清请求有没有送达。
    let connected = false
    const request = send(base, { method: "POST", path: root + path, agent: false, headers: { ...headers, "content-length": body.length } }, response => {
      if (job.removed || job.ended) return response.destroy()
      resize(job, job.size - body.length)
      receive(id, job, response).catch(() => {
        response.destroy()
        fail(id, job, 502, "图像接口的响应中断或过大。")
      })
    })
    job.request = request
    request.on("socket", socket => socket.once(base.protocol === "https:" ? "secureConnect" : "connect", () => { connected = true }))
    request.on("error", () => {
      if (job.removed || job.ended) return
      // 没连上就没有发出请求，可以放心让浏览器直连。
      if (!connected) job.refused = true
      fail(id, job, 502, "图像接口的连接已中断。渠道可能仍会计费。")
    })
    job.timer = setTimeout(() => {
      fail(id, job, 504, "图像生成超过 10 分钟，已停止等待。渠道可能仍会计费。")
      request.destroy()
    }, limit.timeout)
    request.end(body)
  }

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, state: string, headers: Record<string, string> = {}, parts: Buffer[] = []) => {
      if (res.destroyed) return
      const length = parts.reduce((sum, part) => sum + part.length, 0)
      res.writeHead(status, {
        "cache-control": "no-store", "x-content-type-options": "nosniff", "x-relay": state,
        ...status === 204 ? {} : { "content-length": String(length) }, ...headers,
      })
      for (const part of parts) res.write(part)
      res.end()
    }
    if (req.url === "/relay/ready" && req.method === "HEAD") return reply(204, "ready")
    // 先收完再回答。上传到一半就关闭连接，浏览器只会看到网络错误，不知道可以直连。
    const refuse = async (status: number) => {
      if (!req.complete) await new Promise(resolve => { req.once("end", resolve).once("close", resolve).resume() })
      reply(status, "refused")
    }
    const [, id, path, from] = route.exec(req.url!) ?? []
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
      if (Number(req.headers["content-length"] ?? 0) > limit.body) return refuse(413)
      const mine = [...jobs.values()].filter(item => item.owner === owner).length
      if (used >= limit.total || jobs.size >= limit.jobs || mine >= limit.perKey) return refuse(503)
      const created: Job = { owner, size: 0, parts: [], length: 0, ready: 0, type: "", waiting: new Set() }
      jobs.set(id, created)
      const chunks: Buffer[] = []
      let fits = await available()
      try {
        for await (const chunk of req as AsyncIterable<Buffer>) {
          if (!fits || created.removed) continue
          resize(created, created.size + chunk.length)
          chunks.push(chunk)
          if (created.size > limit.body || used > limit.total) {
            fits = false
            chunks.length = 0
            resize(created, 0)
          }
        }
      } catch {
        // 没收全就不会向上游请求，释放内存。
        return remove(id, created)
      }
      if (created.removed) return reply(404, "none")
      if (!fits) {
        remove(id, created)
        return reply(503, "refused")
      }
      const forwarded = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ")
      start(id, created, path, {
        authorization: key, "content-type": req.headers["content-type"] ?? "application/json", "x-forwarded-for": forwarded,
      }, Buffer.concat(chunks))
      return reply(202, "pending")
    }
    if (!job || path) return reply(404, "none")
    if (req.method === "DELETE") {
      remove(id, job)
      return reply(204, "removed")
    }
    if (req.method !== "GET") return reply(405, "none")
    const offset = Number(from ?? 0)
    if (!job.ended && job.ready <= offset) await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        job.waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, limit.wait)
      job.waiting.add(done)
      res.once("close", done)
    })
    if (job.removed || offset > job.ready) return reply(404, "none")
    if (job.refused) return reply(200, "refused")
    if (!job.ended && job.ready === offset) return reply(202, "pending")
    const parts: Buffer[] = []
    let passed = 0
    for (const part of job.parts) {
      const piece = part.subarray(Math.max(0, offset - passed), Math.max(0, job.ready - passed))
      if (piece.length) parts.push(piece)
      passed += part.length
    }
    // 取走后仍保留，浏览器存好并发送 DELETE 才删除。正文按二进制返回，原类型放在 x-relay-type。
    reply(200, job.ended ? "done" : "partial", {
      "content-type": "application/octet-stream", "x-relay-status": String(job.status), "x-relay-type": job.type,
    }, parts)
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
    // 浏览器中途断开时 pipe 不会关闭来源，要自己释放到静态服务的连接。
    res.once("close", () => { if (!res.writableFinished) forward.destroy() })
    req.pipe(forward)
  }).listen(port)
}
