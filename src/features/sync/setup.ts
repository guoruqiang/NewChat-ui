import { parseUrl } from "@/lib/compat"
import { forgetConfig, saveConfig, syncLock } from "./config"
import { BadData, createVault, openVault, randomId, readVault, type Vault } from "./crypto"
import { DavError, openDrive, type Drive, type Files } from "./dav"
import { stopSyncing } from "./scheduler"

/** 用户填写的网盘地址。网页不能访问 http 地址，账号另外填写。 */
export function driveUrl(value: string) {
  const url = parseUrl(value.trim())
  if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash) return
  return url.href
}

async function findVault(files: Files): Promise<Vault | undefined> {
  try { return readVault(await files.get("vault.json")) } catch (error) {
    if (error instanceof DavError && error.problem === "missing") return
    throw error
  }
}

/** 在网盘里试着新建、读取和删除一个小文件，再看有没有已有的同步数据。 */
export async function connect(drive: Drive, signal: AbortSignal) {
  const files = openDrive(drive, signal)
  await files.mkdir("")
  const path = "test-" + randomId()
  const sent = crypto.getRandomValues(new Uint8Array(32))
  await files.put(path, sent)
  const back = await files.get(path).finally(() => files.remove(path))
  if (back.length !== sent.length || back.some((byte, index) => byte !== sent[index])) throw new BadData()
  return findVault(files)
}

/** 新建或打开网盘里的同步数据，并保存到本机。密码不对时抛出 WrongPassword。 */
export async function enable(account: string, kind: string, drive: Drive, vault: Vault | undefined, password: string, signal: AbortSignal) {
  const files = openDrive(drive, signal)
  const { vault: opened, keys } = vault ? { vault, keys: await openVault(vault, password) } : await createVault(password)
  for (const name of ["", "devices", "objects"]) await files.mkdir(name)
  if (!vault) {
    await files.put("vault.json", JSON.stringify(opened))
    // 另一台设备可能刚好也在设置，以网盘里实际保存的为准。
    if ((await findVault(files))?.id !== opened.id) throw new BadData()
  }
  signal.throwIfAborted()
  await saveConfig(account, { kind, drive, vault: opened.id, keys })
}

/** 停用同步。erase 表示同时删除网盘里的同步数据，删除失败时保持开启。 */
export async function disable(account: string, drive: Drive, erase: boolean) {
  if (!erase) return forgetConfig(account)
  // 等正在进行的同步停下再删，避免删完又传上去。
  stopSyncing()
  await navigator.locks.request(syncLock(account), async () => {
    await openDrive(drive, new AbortController().signal).remove("")
    await forgetConfig(account)
  })
}
