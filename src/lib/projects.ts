import { createContext, useContext, useEffect, useState } from "react"
import { useAuiState } from "@assistant-ui/react"
import { get, promisifyRequest } from "idb-keyval"
import type { Original } from "./files"
import type { DocumentInfo } from "@/features/attachments/limits"
import { getAccountId } from "./api/session"
import { chatStore, prefixFor } from "./storage"

export type ProjectFile = { name: string; text: string; fileId?: string; info?: DocumentInfo; fileSize?: number }
export type ProjectDraftFile = ProjectFile & { original?: Original }
export type Project = { id: string; name: string; instructions: string; files: ProjectFile[]; review?: boolean; pinned?: number }
export const projectKey = (account: string) => prefixFor(account) + "projects"
const changes = new EventTarget()
export function refreshProjects(account: string) {
  changes.dispatchEvent(new Event(account))
}

export async function readProjects(account: string) {
  return await get<Project[]>(projectKey(account), chatStore) ?? []
}

export async function saveProject(account: string, project: Omit<Project, "files"> & { files: ProjectDraftFile[] }, remove = false) {
  const { withFiles } = await import("./files")
  if (getAccountId() !== account) throw new Error("账号已切换。")
  await withFiles(account, async directory => {
    const key = projectKey(account)
    const list = await promisifyRequest<Project[] | undefined>(directory.store.get(key)) ?? []
    const files = remove ? [] : project.files.map(({ original, ...file }) =>
      original ? { ...file, fileId: directory.add(original) } : file)
    const saved = { ...project, files }
    directory.sync("projects", project.id, files)
    directory.store.put(remove ? list.filter(p => p.id !== project.id)
      : list.some(p => p.id === project.id)
        ? list.map(p => p.id === project.id ? saved : p)
        : [saved, ...list], key)
  })
  refreshProjects(account)
}

export const ProjectContext = createContext<{ projects: Project[]; error: boolean }>({ projects: [], error: false })

export function useProjectDirectory(account: string) {
  const [projects, setProjects] = useState<Project[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    let version = 0
    function load() {
      const current = ++version
      readProjects(account).then(list => {
        if (current === version) {
          setProjects(list.sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0)))
          setError(false)
        }
      }, () => { if (current === version) setError(true) })
    }
    changes.addEventListener(account, load)
    load()
    return () => {
      version++
      changes.removeEventListener(account, load)
    }
  }, [account])
  return { projects, error }
}

export function useProjects() {
  const { projects, error } = useContext(ProjectContext)
  const custom = useAuiState(s => s.threads.threadItems.find(item => item.id === s.threads.mainThreadId)?.custom)
  return { projects, current: custom?.locked ? undefined : projects.find(p => p.id === custom?.projectId), error }
}
