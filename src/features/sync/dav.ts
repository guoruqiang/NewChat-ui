import { anySignal } from "@/lib/compat"
import type { Bytes } from "./crypto"

/** server 是后端约定的服务编号，由本站转发。url 是用户填写的地址，浏览器直接连接。 */
export type Drive = { user: string; password: string } & ({ server: string; url?: undefined } | { url: string; server?: undefined })

export const folder = "NewChat-ui"

export type Problem = "network" | "redirect" | "account" | "denied" | "busy" | "space" | "large" | "missing" | "other"
export class DavError extends Error {
  readonly problem: Problem
  readonly status?: number
  /** 网盘要求等待的秒数。 */
  readonly wait?: number
  constructor(problem: Problem, { status, detail, wait }: { status?: number; detail?: string; wait?: number } = {}) {
    super(detail ?? "")
    this.problem = problem
    this.status = status
    this.wait = wait
  }
}

const problems: Record<number, Problem> = {
  401: "account", 403: "denied", 404: "missing", 409: "missing", 413: "large", 429: "busy", 503: "busy", 507: "space",
}

export type Files = ReturnType<typeof openDrive>

export function openDrive(drive: Drive, signal: AbortSignal) {
  const root = (drive.server !== undefined ? "/backend/dav/" + drive.server : drive.url.replace(/\/+$/, "")) + "/" + folder + "/"
  const account = btoa(Array.from(new TextEncoder().encode(drive.user + ":" + drive.password), n => String.fromCharCode(n)).join(""))

  async function send(method: string, path: string, allowed: number[], init: { body?: Bytes | string; headers?: Record<string, string> } = {}) {
    signal.throwIfAborted()
    let response: Response
    try {
      response = await fetch(root + path, {
        method, body: init.body, headers: { Authorization: "Basic " + account, ...init.headers },
        // 不带 Cookie，不跟随跳转：有的网盘会把下载转到别的网站，网页读不到内容。
        credentials: "omit", cache: "no-store", redirect: "manual", referrerPolicy: "no-referrer",
        signal: anySignal([signal, AbortSignal.timeout(5 * 60_000)]),
      })
    } catch {
      signal.throwIfAborted()
      throw new DavError("network")
    }
    if (response.type === "opaqueredirect" || response.status >= 300 && response.status < 400) throw new DavError("redirect")
    if (response.ok || allowed.includes(response.status)) return response
    const { status, headers } = response
    const wait = Number(headers.get("retry-after")) || undefined
    // 后端自己的说明带有这个响应头，其余内容来自网盘，可能是整页 HTML，不显示。
    const own = headers.has("x-job-state") ? await response.json().catch(() => undefined) : undefined
    throw new DavError(problems[status] ?? "other", { status, wait, detail: own?.error?.message })
  }

  async function mkdir(path: string) {
    await send("MKCOL", path, [405])
  }
  return {
    mkdir,
    async get(path: string): Promise<Bytes> {
      const response = await send("GET", path, [])
      try { return new Uint8Array(await response.arrayBuffer()) } catch {
        signal.throwIfAborted()
        throw new DavError("network")
      }
    },
    async put(path: string, body: Bytes | string, headers?: Record<string, string>) {
      await send("PUT", path, [], { body, headers })
    },
    async remove(path: string) {
      await send("DELETE", path, [404])
    },
    /** 目录里的文件和它们的版本标记。没有标记的文件每次都要重新读取。 */
    async list(path: string): Promise<{ name: string; tag: string }[]> {
      const response = await send("PROPFIND", path, [404], { headers: { Depth: "1" } })
      if (response.status === 404) return []
      const page = new DOMParser().parseFromString(await response.text(), "application/xml")
      return [...page.getElementsByTagNameNS("DAV:", "response")].flatMap(item => {
        const value = (name: string) => item.getElementsByTagNameNS("DAV:", name)[0]?.textContent?.trim() ?? ""
        const href = value("href")
        if (!href || href.endsWith("/")) return []
        const tag = value("getetag") || [value("getlastmodified"), value("getcontentlength")].filter(Boolean).join(" ")
        return [{ name: href.slice(href.lastIndexOf("/") + 1), tag }]
      })
    },
  }
}
