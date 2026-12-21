export type Kind = "markdown" | "text" | "csv" | "code"
export type FileScope = { account: string; threadId: string; temporary?: boolean }
export type ArtifactRef = { id: string; name: string; kind: Kind; version: number }
export type FileDecision = "pending" | "kept" | "discarded"
export type Proposal = { source: string; base: number; content?: string; decision: FileDecision; revision: number }
export type ArtifactIndex = ArtifactRef & { group?: string; threadId: string; messageId: string; size: number }
export type Version = {
  version: number; base?: number; text: string; by: "model" | "user" | "restore"
  created: number; conflict?: boolean; restoredFrom?: number
}
export type Artifact = ArtifactIndex & { review?: Proposal; versions: Version[]; copiedFrom?: { id: string; version: number } }

export const badPath = "请使用支持的文件扩展名和安全的相对路径。"
export const unavailable = "文件或指定版本不在本次授权范围内。"
export const tooLarge = "单个成果不能超过 2 MB，请缩短内容或下载编辑稿。"
export const nameTaken = "本对话已有同名成果，请更换名称或指定版本。"

export function relativePath(name: string) {
  const parts = name.split("/")
  if (name.length > 240 || name !== name.normalize("NFC") || parts.length > 12 || parts.some(part =>
    !part || part.length > 120 || part.trim() !== part || part.startsWith(".") || part.endsWith(".") ||
    /[\\:*?"<>|%\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error(badPath)
  return parts
}

export function fileKind(name: string): Kind {
  const leaf = relativePath(name).at(-1)!
  if (/\.(?:md|markdown)$/i.test(leaf)) return "markdown"
  if (/\.csv$/i.test(leaf)) return "csv"
  if (/\.(?:txt|tsv|log)$/i.test(leaf)) return "text"
  if (/\.(?:html?|css|scss|less|js|jsx|tsx?|mjs|cjs|vue|svelte|py|java|kt|c|h|hpp|cpp|rs|go|rb|r|swift|cs|php|sql|jsonl?|ya?ml|xml|toml|ini|tex|bib|sh|lua|dart|diff|patch)$/i.test(leaf)) return "code"
  throw new Error(badPath)
}

export function refOf({ id, name, kind, version }: ArtifactRef): ArtifactRef {
  return { id, name, kind, version }
}

export function versionOf(file: Artifact, version: number) {
  const item = file.versions[version - 1]
  if (!item || item.version !== version) throw new Error(unavailable)
  return item
}
