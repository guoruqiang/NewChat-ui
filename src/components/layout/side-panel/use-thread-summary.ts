import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useAuiState, type ThreadMessage } from "@assistant-ui/react"
import { forThread, generation, listen, loadArtifact } from "@/features/artifacts/store"
import { diff } from "@/features/artifacts/code/diff"
import { refOf, type ArtifactIndex, type ArtifactRef, type FileScope } from "@/features/artifacts/types"
import { sourceLink } from "@/lib/api/search"
import { getSession } from "@/lib/api/session"
import type { TaskState } from "@/runtime/tasks/state"

export function summarize(messages: readonly ThreadMessage[], files: ArtifactIndex[] = []) {
  const tasks: TaskState[] = []
  const answers = new Set<string>()
  const artifacts = new Map<string, ArtifactRef>()
  const sources = new Map<string, { url: string; title: string; messageId: string }>()
  const attachments = []
  function addSource(url: string, title: string | undefined, messageId: string) {
    const source = sourceLink(url, title, getSession()?.apiKey)
    if (source && !sources.has(source.url)) sources.set(source.url, { ...source, messageId })
  }
  for (const message of messages) {
    if (message.role === "user") {
      for (const { id, name } of message.attachments) attachments.push({ id, name, messageId: message.id })
    }
    if (message.role !== "assistant") continue
    answers.add(message.id)
    for (const part of message.content) {
      if (part.type === "source" && part.sourceType === "url") addSource(part.url, part.title, message.id)
      if (part.type !== "data" || part.name !== "task") continue
      const task = part.data as TaskState
      tasks.push({ ...task, messageId: message.id })
      for (const file of task.artifacts ?? []) artifacts.set(file.id, file)
      for (const agent of task.agents) for (const source of agent.sources) addSource(source.url, source.title, message.id)
    }
  }
  for (const file of files) {
    const existing = artifacts.get(file.id)
    if (existing ? existing.version < file.version : answers.has(file.messageId)) artifacts.set(file.id, refOf(file))
  }
  const all = tasks.flatMap(task => task.agents.map(agent => ({ ...agent, taskId: task.id, messageId: task.messageId })))
    .reverse().sort((a, b) => b.created - a.created)
  const active = (agent: typeof all[number]) => ["waiting", "running", "input", "paused"].includes(agent.phase)
  return {
    tasks, agents: { active: all.filter(active), done: all.filter(a => !active(a)) },
    attachments, artifacts: [...artifacts.values()], sources: [...sources.values()],
    messageId: messages.findLast(m => m.role === "assistant" && m.status.type !== "running")?.id,
  }
}

export function useThreadSummary({ account, threadId, temporary }: FileScope) {
  const messages = useAuiState(s => s.thread.messages)
  const revision = useSyncExternalStore(listen, generation)
  const [files, setFiles] = useState<ArtifactIndex[]>()
  const [indexFailed, setIndexFailed] = useState(false)
  useEffect(() => {
    let live = true
    forThread({ account, threadId, temporary }).then(index => {
      if (live) { setFiles(index); setIndexFailed(false) }
    }, () => { if (live) setIndexFailed(true) })
    return () => { live = false }
  }, [account, threadId, temporary, revision])
  const summary = useMemo(() => summarize(messages, files), [messages, files])
  const [changes, setChanges] = useState<{ files: number; additions: number; deletions: number }>()
  const [failed, setFailed] = useState(false)
  const ids = summary.tasks.filter(t => t.mode === "code").flatMap(t => t.artifacts?.map(f => f.id) ?? []).join(",")
  useEffect(() => {
    if (!ids) return
    let live = true
    const scope = { account, threadId, temporary }
    Promise.all([...new Set(ids.split(","))].map(id => loadArtifact(scope, id))).then(files => {
      if (!live) return
      const totals = { files: 0, additions: 0, deletions: 0 }
      for (const file of files) {
        if (file.review?.content === undefined) continue
        const change = diff(file.versions[0].text, file.review.content)
        totals.files++
        totals.additions += change.additions
        totals.deletions += change.deletions
      }
      setFailed(false)
      setChanges(totals)
    }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [ids, revision, account, threadId, temporary])
  return { ...summary, files, changes: ids && !failed ? changes : undefined, failed: indexFailed || !!ids && failed }
}
