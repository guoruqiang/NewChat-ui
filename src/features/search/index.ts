import { getMany } from "idb-keyval"
import { visibleText } from "@/components/assistant-ui/elements/citations"
import { getSession } from "@/lib/api/session"
import { chatStore, prefixFor } from "@/lib/storage"
import { quotedText } from "@/runtime/context"
import { redactCredentials } from "@/runtime/tasks/redact"

type Entry = { title: string; text: string; tokens: Set<string> }

function terms(text: string) {
  const words = new Set<string>()
  for (const token of text.toLowerCase().match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(token)) {
      const chars = Array.from(token)
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i])
    } else words.add(token)
  }
  return words
}

export function createIndex() {
  const entries = new Map<string, Entry>()
  const lookup = new Map<string, Set<string>>()
  function remove(id: string) {
    const entry = entries.get(id)
    if (!entry) return
    for (const term of entry.tokens) {
      const set = lookup.get(term)!
      set.delete(id)
      if (!set.size) lookup.delete(term)
    }
    entries.delete(id)
  }
  function put(id: string, title: string, raw?: string) {
    remove(id)
    const { messages } = raw ? JSON.parse(raw) : { messages: [] }
    const parts = []
    if (Array.isArray(messages)) for (const item of messages) {
      const message = item?.message
      if (!Array.isArray(message?.content) || !["user", "assistant"].includes(message.role)) continue
      const lines = []
      for (const part of message.content) if (part?.type === "text" && typeof part.text === "string") lines.push(part.text)
      const body = lines.join("\n")
      const quote = message.metadata?.custom?.quote
      parts.push(message.role === "assistant" ? visibleText(body) : message.metadata?.custom?.runOutput === true
        ? body : quotedText(body, typeof quote?.text === "string" ? quote : undefined))
    }
    const key = getSession()?.apiKey
    title = redactCredentials(title, key)
    const text = redactCredentials(parts.join("\n"), key)
    const tokens = terms(title + "\n" + text)
    entries.set(id, { title, text, tokens })
    for (const term of tokens) {
      const ids = lookup.get(term) ?? new Set<string>()
      ids.add(id)
      lookup.set(term, ids)
    }
  }
  function search(query: string) {
    const needle = query.trim().toLowerCase()
    const sets = [...terms(needle)].map(term => lookup.get(term) ?? new Set<string>()).sort((a, b) => a.size - b.size)
    const results = []
    for (const id of sets[0] ?? entries.keys()) {
      if (!sets.every(ids => ids.has(id))) continue
      const { title, text } = entries.get(id)!
      const position = text.toLowerCase().indexOf(needle)
      if (position < 0 && !title.toLowerCase().includes(needle)) continue
      const start = Math.max(0, position - 24)
      results.push({ id, title, snippet: text.slice(start, start + 90 + needle.length) })
    }
    return results
  }
  return { entries, put, remove, search }
}

export async function readBatch(account: string, ids: string[]) {
  await new Promise<void>(done => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => done())
    else window.setTimeout(done, 0)
  })
  return getMany<string>(ids.map(id => prefixFor(account) + "messages:" + id), chatStore)
}
