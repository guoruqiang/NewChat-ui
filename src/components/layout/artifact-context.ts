import { createContext, useContext } from "react"
import type { ArtifactRef } from "@/features/artifacts/types"

export type OpenFile = { threadId: string; file: ArtifactRef }
export const ArtifactContext = createContext<(target: OpenFile) => void>(() => {})
export const useOpenFile = () => useContext(ArtifactContext)

export const SidePanelContext = createContext<(taskId?: string) => void>(() => {})
