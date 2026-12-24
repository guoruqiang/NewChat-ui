import { lazy, Suspense, type Ref, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import {
  AssistantRuntimeProvider,
  type ChatModelAdapter, type LocalRuntimeOptions,
  InMemoryThreadListAdapter,
  useAui,
  useRuntimeAdapters,
  useLocalRuntime,
  useRemoteThreadListRuntime,
} from "@assistant-ui/react"
import { Thread } from "@/components/assistant-ui/elements/thread.aui"
import { ThreadSwitchContext, type BeginThreadSwitch } from "@/components/assistant-ui/elements/thread-switch"
import { CloneThreadShell } from "@/components/layout/clone-thread-shell"
import { SettingsContext, type SettingsRequest } from "@/components/layout/settings-context"
import { useBalance } from "@/features/account/use-balance"
import { modelCatalog } from "@/lib/model-catalog"
import { ModelPreference, useStoredModel } from "@/lib/model-preference"
import { site } from "@/config/site"
import { createAttachmentAdapter } from "@/features/attachments/adapter"
import { authStore, expireSession, getOAuthDraft, isSessionExpired } from "@/features/auth/auth-store"
import { RestoreDraft } from "@/features/auth/restore-draft"
import { ProjectContext, useProjectDirectory } from "@/lib/projects"
import { createChatStorage, historyErrors } from "@/lib/storage"
import { savedEffort, savePreference, Options, useFeature } from "@/lib/chat-options"
import type { Session } from "@/lib/types"
import { rememberQueued } from "@/runtime/context"
import { createFollowUps, createModelAdapter, modelForRun, type TextRequest } from "@/runtime/model-adapter"
import { withChatErrors } from "./chat-errors"
import { histories, ScheduleContext, threadLock, useScheduleRunner } from "@/features/schedule/runner"
import { ChatState } from "./chat-state"
import { createSpeechAdapters } from "./speech"
import "@/styles/chat.css"

const SettingsDialog = lazy(() => import("@/components/layout/settings-dialog"))

// 每个已挂载的会话只观察自己的运行时。队列还有下一问时不能销毁它。
function useTaskQueue(model: ChatModelAdapter, adapters: LocalRuntimeOptions["adapters"], temporary = false) {
  const aui = useAui()
  const [enabled, setEnabled] = useState(false)
  const [memory] = useFeature("memory")
  const [suggestions] = useFeature("suggestions")
  const suggestion = useMemo(() => suggestions ? createFollowUps(temporary ? undefined : () => aui.threadListItem.getState().remoteId) : undefined, [aui, suggestions, temporary])
  const memoryRun = useRef<TextRequest | undefined>(undefined)
  // runStart 只通知已开始；适配器收到本轮 runConfig，包含定时检查指定的模型。
  const adapter = useMemo<ChatModelAdapter>(() => ({
    run(options) {
      const selected = modelForRun(options)
      suggestion?.start(selected)
      const session = authStore.getSession()
      if (memory && !temporary && selected && session && !aui.threadListItem.getState().custom?.locked) {
        const chat = modelCatalog(session).snapshot().models.find(m => m.id === selected)?.protocol === "chat"
        memoryRun.current = { session, model: selected, chat }
      }
      return model.run(options)
    },
  }), [aui, memory, model, suggestion, temporary])
  const runtime = useLocalRuntime(adapter, { adapters: { ...adapters, suggestion }, unstable_enableMessageQueue: enabled })
  const thread = runtime.thread
  const history = useRuntimeAdapters()?.history
  useEffect(() => {
    if (temporary || !history || !site.imageRelay || !navigator.locks) return
    const session = authStore.getSession()
    if (!session || session.apiBase !== site.apiBase) return
    const controller = new AbortController()
    const { signal } = controller
    let checked = false
    let running = false
    const ready = () => !signal.aborted && !thread.getState().isLoading && !thread.getState().isRunning &&
      authStore.getSession() === session
    const recover = () => {
      if (thread.getState().isRunning) { running = true; checked = false }
      if (!ready() || checked) return
      const id = aui.threadListItem.getState().remoteId
      if (!id) return
      checked = true
      // 运行时先结束，历史适配器稍后才把图片合入。不要把刚显示的图片再次当作刷新恢复。
      const finished = running ? thread.getState().messages.at(-1) : undefined
      running = false
      void import("@/lib/image-jobs").then(({ recoverImages }) => recoverImages(session, id, signal, async () => {
        if (!ready()) return
        const repo = await history.load()
        if (ready() && repo.messages.length && aui.threadListItem.getState().remoteId === id) thread.import(repo)
      }, finished)).catch(() => { if (!signal.aborted) historyErrors.dispatchEvent(new Event("error")) })
    }
    const stop = thread.subscribe(recover)
    recover()
    return () => { stop(); controller.abort() }
  }, [aui, history, temporary, thread])
  useEffect(() => {
    if (!history || temporary || !navigator.locks || !site.features.schedule) return
    const id = aui.threadListItem.getState().id
    histories.set(id, history)
    // 手动发问期间，其他标签的定时检查也要顺延。
    let release: (() => void) | undefined
    const start = thread.unstable_on("runStart", () => {
      const remote = aui.threadListItem.getState().remoteId
      if (!remote) return
      const busy = new Promise<void>(done => { release = done })
      void navigator.locks.request(threadLock(remote), { ifAvailable: true }, lock => lock ? busy : undefined)
    })
    const end = thread.unstable_on("runEnd", () => release?.())
    return () => { start(); end(); release?.(); histories.delete(id) }
  }, [aui, history, temporary, thread])
  useEffect(() => {
    if (!memory || temporary) return
    const controller = new AbortController()
    const locked = () => !!aui.threadListItem.getState().custom?.locked
    const end = thread.unstable_on("runEnd", () => {
      const pending = memoryRun.current
      memoryRun.current = undefined
      const threadId = aui.threadListItem.getState().remoteId
      if (!pending || !threadId || locked()) return
      const { messages } = thread.getState()
      void import("@/features/memory/store").then(({ extract }) =>
        extract({ ...pending, threadId }, messages, controller.signal, locked))
    })
    return () => { memoryRun.current = undefined; end(); controller.abort() }
  }, [aui, memory, temporary, thread])
  useEffect(() => thread.composer.unstable_on("send", () => rememberQueued(thread)), [thread])
  useEffect(() => thread.subscribe(() => {
    const { messages, isRunning } = thread.getState()
    const last = messages.at(-1)
    setEnabled(thread.composer.getState().queue.length > 0 || isRunning && last?.role === "assistant" &&
      last.content.some(part => part.type === "data" && part.name === "task"))
  }), [thread])
  return runtime
}

function Chat({ session, onExpired }: { session: Session; onExpired: (draft: string) => void }) {
  const [temporary, setTemporary] = useState(false)
  const [pages] = useFeature("pages")
  const [page, showPage] = useState<string>()
  const exitTemporary = useRef<() => void>(null)
  const directory = useProjectDirectory(session.accountId)
  const balance = useBalance(session)
  const preference = useStoredModel(session.keyId ?? session.accountId)
  const [settings, openSettings] = useState<SettingsRequest>()
  const beginSwitch = useRef<BeginThreadSwitch | null>(null)
  const key = "new-api-chat:" + session.accountId + ":effort"
  const [effort, change] = useState(() => savedEffort(key))
  function setEffort(value: string) {
    change(value)
    savePreference(key, value)
  }
  const speech = useMemo(() => createSpeechAdapters(site.features), [])
  const adapter = useMemo(() => createChatStorage(session.accountId), [session.accountId])
  const runtime = useRemoteThreadListRuntime({
    runtimeHook: function useChatRuntime() {
      const aui = useAui()
      const active = useSyncExternalStore(authStore.subscribe, authStore.getSession)
      const model = useMemo(() => withChatErrors(
        createModelAdapter(() => aui.threadListItem.getState().custom?.projectId, () => {
          const item = aui.threadListItem.getState()
          return item.remoteId ?? item.id
        }, () => !!aui.threadListItem.getState().custom?.locked),
        () => { if (active) expireSession(active) },
      ), [aui, active])
      const context = useRuntimeAdapters()?.modelContext
      const attachments = useMemo(
        () => createAttachmentAdapter(() => context?.getModelContext().config?.modelName),
        [context],
      )
      return useTaskQueue(model, { attachments, ...speech })
    },
    adapter,
  })
  useScheduleRunner(session.accountId, runtime.threads)
  return (
    <ProjectContext.Provider value={directory}>
      <ModelPreference.Provider value={preference}>
        <SettingsContext.Provider value={{ balance, open: openSettings }}>
          <ScheduleContext.Provider value={runtime.threads}>
          <AssistantRuntimeProvider runtime={runtime}>
            <RestoreDraft />
            <Options.Provider value={{ effort, setEffort, temporary: false }}>
              <ThreadSwitchContext.Provider value={beginSwitch}>
                <ChatState thread={runtime.thread} onExpired={onExpired} account={session.accountId}
                  temporary={temporary} viewingPage={pages && page !== undefined}
                  onNavigate={() => { showPage(undefined); exitTemporary.current?.() }} />
                {!temporary && <CloneThreadShell signedIn page={page} showPage={showPage}
                  onTemporary={() => { showPage(undefined); setTemporary(true) }}>
                  <Thread signedIn />
                </CloneThreadShell>}
              </ThreadSwitchContext.Provider>
              {/* 从临时聊天打开设置时，备份和清空仍只操作本机的持久会话。 */}
              {settings && (
                <Suspense fallback={null}>
                  <SettingsDialog session={session} request={settings} balance={balance} onClose={() => openSettings(undefined)} />
                </Suspense>
              )}
            </Options.Provider>
          </AssistantRuntimeProvider>
          </ScheduleContext.Provider>
          {temporary && <TemporaryChat ref={exitTemporary} onClose={() => setTemporary(false)} />}
        </SettingsContext.Provider>
      </ModelPreference.Provider>
    </ProjectContext.Provider>
  )
}

function TemporaryChat({ onClose, ref }: { onClose(): void; ref: Ref<() => void> }) {
  const adapter = useMemo(() => new InMemoryThreadListAdapter(), [])
  const [effort, setEffort] = useState("low")
  const runtime = useRemoteThreadListRuntime({
    adapter,
    runtimeHook: function useTemporaryRuntime() {
      const aui = useAui()
      const session = useSyncExternalStore(authStore.subscribe, authStore.getSession)
      const model = useMemo(() => withChatErrors(createModelAdapter(undefined, () => {
        const item = aui.threadListItem.getState()
        return item.remoteId ?? item.id
      }), () => { if (session) expireSession(session) }), [aui, session])
      const context = useRuntimeAdapters()?.modelContext
      const attachments = useMemo(
        () => createAttachmentAdapter(() => context?.getModelContext().config?.modelName), [context],
      )
      return useTaskQueue(model, { attachments }, true)
    },
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Options.Provider value={{ effort, setEffort, temporary: true }}>
        <CloneThreadShell signedIn temporary ref={ref} onTemporary={onClose}>
          <Thread signedIn temporary />
        </CloneThreadShell>
      </Options.Provider>
    </AssistantRuntimeProvider>
  )
}

function Welcome({ expiredDraft }: { expiredDraft?: string }) {
  // 访客只借用输入框，不创建账号存储或发起 API 请求。
  const adapters = useMemo(() => createSpeechAdapters({ ...site.features, readAloud: false }), [])
  const runtime = useLocalRuntime({ run: async () => ({}) }, { adapters })
  useEffect(() => {
    const draft = expiredDraft ?? getOAuthDraft()
    if (draft) runtime.thread.composer.setText(draft)
  }, [expiredDraft, runtime])
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <CloneThreadShell signedIn={false}>
        <Thread signedIn={false} expired={expiredDraft !== undefined} />
      </CloneThreadShell>
    </AssistantRuntimeProvider>
  )
}

export default function App() {
  const session = useSyncExternalStore(authStore.subscribe, authStore.getSession)
  const [expiredDraft, setExpiredDraft] = useState<string>()
  // 过期草稿只属于这一次提示。新登录结果不能沿用过期状态。
  useEffect(() => authStore.subscribe(() => {
    if (!isSessionExpired()) setExpiredDraft(undefined)
  }), [])

  if (!session) return <Welcome expiredDraft={expiredDraft} />
  return <Chat key={session.accountId} session={session} onExpired={setExpiredDraft} />
}
