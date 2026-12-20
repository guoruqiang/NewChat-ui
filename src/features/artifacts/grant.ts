import type { RunConfig } from "@assistant-ui/react"
import type { ArtifactRef } from "./types"

// 只有工作区的明确操作能授权本次修订。外部备份、历史元数据和模型参数均不能授予读取权限。
const grants = new WeakMap<RunConfig, ArtifactRef>()
export const grantRevision = (run: RunConfig, target: ArtifactRef) => { grants.set(run, target) }
export function takeRevision(run: RunConfig) {
  const target = grants.get(run)
  grants.delete(run)
  return target
}
