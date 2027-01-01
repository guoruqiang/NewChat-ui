import { get, promisifyRequest, set } from "idb-keyval"
import { chatStore, prefixFor } from "@/lib/storage"
import { randomId, type Keys } from "./crypto"
import type { Drive, Problem } from "./dav"
import type { Vector } from "./merge"
import type { Times } from "./records"

/** 保存在本机的同步设置。vault 是网盘里同步数据的编号，用来发现它被删除或重建。 */
export type Config = { kind: string; drive: Drive; vault: string; keys: Keys }

/** 一条记录：内容的编号、所在的文件、引用的其他文件和各设备的修改次数。 */
export type Entry = { v: string; o: string; b?: string[]; c: Vector }
export type Gone = { t: number; c: Vector }
export type Manifest = {
  format: 1; time: number; records: Record<string, Entry>; gone: Record<string, Gone>
  /** 本设备不再引用的文件和时间，过一段时间后由本设备删除。 */
  unused: Record<string, number>
  originals: { on: boolean; at: number }
}
export type State = Omit<Manifest, "format" | "time" | "records"> & {
  device: string; records: Record<string, Entry & Times & { m: string; d?: string }>
  others: Record<string, { tag: string; manifest: Manifest }>
  published?: { digest: string; time: number }
}

export class SyncError extends Error {
  readonly reason: "missing" | "replaced" | "stopped"
  constructor(reason: SyncError["reason"]) {
    super()
    this.reason = reason
  }
}

/** 上次同步的结果，所有标签页共用。done 是最近一次成功的时间。 */
export type Status = { done?: number; skipped?: number; storage?: string; failure?: Failure }
export type Failure = {
  problem: Problem | SyncError["reason"] | "unknown"; status?: number
  /** 本站后端的说明。网盘返回的内容可能是整页 HTML，不显示。 */
  detail?: string
}

/** 一次同步检查过的对话。ids 为空表示全部，written 为空表示本机没有变化。 */
export type Checked = { from: number; ids?: string[]; retry: string[]; written?: string[] }
/** 各标签页之间的通知。config 表示设置变了，dirty 是刚改过的对话。 */
export type Notice = { config: true } | { dirty: string } | { checked: Checked } | { status: Status }
export const channelName = (account: string) => prefixFor(account) + "sync"
function notifyConfig(account: string) {
  if (typeof BroadcastChannel === "undefined") return
  const channel = new BroadcastChannel(channelName(account))
  channel.postMessage({ config: true } satisfies Notice)
  channel.close()
}

const configKey = (account: string) => prefixFor(account) + "sync"
const stateKey = (account: string) => prefixFor(account) + "sync-state"
const statusKey = (account: string) => prefixFor(account) + "sync-status"
export const syncLock = (account: string) => "sync:" + account
export const readConfig = (account: string) => get<Config>(configKey(account), chatStore)
export const readState = (account: string) => get<State>(stateKey(account), chatStore)
export const readStatus = (account: string) => get<Status>(statusKey(account), chatStore)
export const saveStatus = (account: string, status: Status) => set(statusKey(account), status, chatStore)
export async function originalsOn(account: string) { return !!(await readState(account))?.originals.on }

export async function saveConfig(account: string, config: Config) {
  const state: State = { device: randomId(), records: {}, gone: {}, unused: {}, others: {}, originals: { on: false, at: 0 } }
  await chatStore("readwrite", store => {
    store.put(config, configKey(account))
    store.put(state, stateKey(account))
    store.delete(statusKey(account))
    return promisifyRequest(store.transaction)
  })
  notifyConfig(account)
}
/** 停用同步。网盘账号、应用密码和密钥一起从本机删除。 */
export async function forgetConfig(account: string) {
  await chatStore("readwrite", store => {
    for (const key of [configKey, stateKey, statusKey]) store.delete(key(account))
    return promisifyRequest(store.transaction)
  })
  notifyConfig(account)
}

// 停用、清除本机记录或在别的标签页重新设置后，正在进行的同步不能再写回旧状态。
export async function saveState(account: string, config: Config, state: State) {
  await chatStore("readwrite", async store => {
    const now = await promisifyRequest<Config | undefined>(store.get(configKey(account)))
    const current = await promisifyRequest<State | undefined>(store.get(stateKey(account)))
    if (now?.vault !== config.vault || current?.device !== state.device) throw new SyncError("stopped")
    store.put(state, stateKey(account))
    await promisifyRequest(store.transaction)
  })
}

/** 换成同时或不再同时同步原始文件。所有设备一起生效。 */
export async function setOriginals(account: string, on: boolean) {
  await chatStore("readwrite", async store => {
    const state = await promisifyRequest<State | undefined>(store.get(stateKey(account)))
    if (!state) return
    state.originals = { on, at: Math.max(Date.now(), state.originals.at + 1) }
    for (const entry of Object.values(state.records)) entry.m = ""
    store.put(state, stateKey(account))
    await promisifyRequest(store.transaction)
  })
  notifyConfig(account)
}
