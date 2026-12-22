import { defaultDirectiveFormatter, type QuoteInfo } from "@assistant-ui/react"

// 只解析本站插入的文件标签。其余文字逐段原样保留，包括用户手写的 :file[...] 等语法。
export function fileSegments(text: string) {
  return text.split(/(:nwafu-file(?:\[[^\]\n]{1,1024}\]|\{label="(?:[^"\\\n]|\\.)+"\}))/g).map((raw, i) => {
    if (i % 2 === 0) return raw
    const part = defaultDirectiveFormatter.parse(raw)[0]
    return part.kind === "mention" ? part : raw
  })
}

export function quotedText(text: string, quote?: QuoteInfo) {
  const body = text.includes(":nwafu-file") ? fileSegments(text).map(part =>
    typeof part === "string" ? part : "@" + part.label).join("") : text
  return quote ? "> " + quote.text + "\n\n" + body : body
}
