import { promisifyRequest } from "idb-keyval"
import { chatStore, prefixFor } from "@/lib/storage"

// 旧版 OAuth 和手动密钥登录共用一个目录。只复制一次，保留手动登录的原件。
// 完成标记独立于账号目录，用户主动清空记录后再次登录不会把旧记录恢复回来。
export async function migrateOAuthHistory(owner: string, keyIds: string[], signal: AbortSignal) {
  const target = prefixFor(owner)
  await chatStore("readwrite", async store => {
    const tx = store.transaction
    const done = promisifyRequest(tx)
    const abort = () => { try { tx.abort() } catch { /* 事务已结束 */ } }
    signal.addEventListener("abort", abort, { once: true })
    try {
      signal.throwIfAborted()
      for (const id of keyIds) {
        const source = prefixFor(id)
        const marker = "new-api-chat:oauth-imported:" + id
        if (source === target || await promisifyRequest(store.get(marker))) continue
        const keys = await promisifyRequest(store.getAllKeys(IDBKeyRange.bound(source, source + "\uffff")))
        for (const key of keys) {
          const suffix = String(key).slice(source.length)
          const value = await promisifyRequest(store.get(key))
          if (suffix === "threads" || suffix === "projects" || suffix === "files") {
            const existing = await promisifyRequest(store.get(target + suffix))
            // 会话索引是 JSON，项目和文件索引是结构化数组，保留原来的引用和消息分支。
            const threads = suffix === "threads"
            const old = threads ? JSON.parse(value) : value
            const current = threads ? JSON.parse(existing ?? "[]") : existing ?? []
            if (!Array.isArray(old) || !Array.isArray(current)) throw new Error("无法读取本机记录")
            const merged = [...current, ...old]
            store.put(threads ? JSON.stringify(merged) : merged, target + suffix)
          } else if (/^(messages|file|scans|reply-draft):/.test(suffix)) {
            store.add(value, target + suffix)
          }
        }
        store.put(true, marker)
      }
      await done
    } catch (error) {
      abort()
      await done.catch(() => undefined)
      throw error
    } finally {
      signal.removeEventListener("abort", abort)
    }
  })
}
