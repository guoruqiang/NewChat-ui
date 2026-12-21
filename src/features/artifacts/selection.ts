import { unavailable } from "./types"

export type Revision = { start: number; end: number; text: string }

// textarea 把 CRLF 显示为一个换行。DOM 和字符串偏移都按 UTF-16 计数。
export function selectRange(source: string, start: number, end: number): Revision {
  let pos = source.indexOf("\r\n")
  while (pos !== -1 && pos < end) {
    if (pos < start) start++
    end++
    pos = source.indexOf("\r\n", pos + 2)
  }
  return { start, end, text: source.slice(start, end) }
}

export function replaceRange(source: string, { start, end, text }: Revision, replacement: string) {
  const split = (pos: number) => /\r\n|[\ud800-\udbff][\udc00-\udfff]/.test(source.slice(pos - 1, pos + 1))
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > source.length || start >= end ||
      split(start) || split(end) || source.slice(start, end) !== text) throw new Error(unavailable)
  return source.slice(0, start) + replacement + source.slice(end)
}
