import type { RunConfig, ThreadMessage } from "@assistant-ui/react"
import type { ImageRegion } from "@/lib/types"
import type { Revision } from "./selection"
import type { ArtifactRef } from "./types"

// 只有工作区的明确操作能授权本次修订。外部备份、历史元数据和模型参数均不能授予读取权限。
export type ImageGrant = { imageId: string; mask?: Blob; region?: ImageRegion; change?: { ratio?: string } }
const grants = new WeakMap<RunConfig, { target?: ArtifactRef; revision?: Revision; imageEdit?: ImageGrant }>()
export function grantImageEdit(imageId: string, mask: Blob) {
  return grantImage(imageId, { mask })
}
export function grantImage(imageId: string, action: Omit<ImageGrant, "imageId">) {
  const imageEdit = { imageId, ...action }
  const run = { custom: {} }
  Object.defineProperty(run.custom, "imageEdit", { value: imageEdit, enumerable: false })
  grants.set(run, { imageEdit })
  return run
}
export function grantRevision(run: Required<RunConfig>, target: ArtifactRef, revision?: Revision) {
  // assistant-ui 将 runConfig 随消息序列化。选区正文仅在本次内存授权中可见。
  if (revision) Object.defineProperty(run.custom, "revision", { value: revision, enumerable: false })
  grants.set(run, { target, revision })
}
export function takeRevision(run: RunConfig) {
  const target = grants.get(run)
  grants.delete(run)
  return target
}

// 用户消息标记也覆盖任务启动前的失败，此时还没有 task 数据。
export function isPartialRevision(messages: readonly ThreadMessage[], index: number) {
  const user = messages[index]?.role === "user" ? index : index - 1
  return messages[user]?.metadata.custom.partialRevision === true
}
