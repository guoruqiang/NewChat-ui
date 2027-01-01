// 内容在浏览器里加密后才离开。网盘和转发它的后端只看到无法辨认的编号和密文。
export type Bytes = Uint8Array<ArrayBuffer>
export type Keys = { data: CryptoKey; name: CryptoKey }
export type Vault = { format: string; id: string; salt: string; iterations: number; key: string }

const format = "newchat-sync/1"
// OWASP 对 PBKDF2-SHA256 的建议值。
const iterations = 600_000
const { subtle } = crypto

export class WrongPassword extends Error {}
export class BadData extends Error {}

export const utf8 = (text: string): Bytes => new TextEncoder().encode(text)
const text = (bytes: Bytes) => new TextDecoder().decode(bytes)
const hex = (bytes: Bytes) => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("")
export const randomId = (size = 8) => hex(crypto.getRandomValues(new Uint8Array(size)))

function toBase64(bytes: Bytes) {
  return btoa(Array.from(bytes, n => String.fromCharCode(n)).join(""))
}
function fromBase64(value: unknown): Bytes {
  if (typeof value !== "string") throw new BadData()
  try { return Uint8Array.from(atob(value), c => c.charCodeAt(0)) } catch { throw new BadData() }
}

async function passwordKey(password: string, salt: Bytes, rounds: number) {
  const material = await subtle.importKey("raw", utf8(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"])
  return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}

// 存在本机的密钥不能导出，页面代码只能用它加解密。
async function keysFrom(master: Bytes): Promise<Keys> {
  const base = await subtle.importKey("raw", master, "HKDF", false, ["deriveKey"])
  const derive = (info: string, type: AesKeyGenParams | HmacKeyGenParams, uses: KeyUsage[]) =>
    subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: utf8(info) }, base, type, false, uses)
  const [data, name] = await Promise.all([
    derive("data", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
    derive("name", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]),
  ])
  return { data, name }
}

async function encrypt(key: CryptoKey, bytes: Bytes, label: string): Promise<Bytes> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(label) }, key, bytes))
  const out = new Uint8Array(iv.length + sealed.length)
  out.set(iv)
  out.set(sealed, iv.length)
  return out
}
async function decrypt(key: CryptoKey, bytes: Bytes, label: string): Promise<Bytes> {
  try {
    return new Uint8Array(await subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: utf8(label) }, key, bytes.slice(12)))
  } catch { throw new BadData() }
}

async function through(bytes: Bytes, stream: CompressionStream | DecompressionStream): Promise<Bytes> {
  const writer = stream.writable.getWriter()
  // 数据损坏时错误会从读取端抛出，这里不再重复报告。
  writer.write(bytes).catch(() => {})
  writer.close().catch(() => {})
  try { return new Uint8Array(await new Response(stream.readable).arrayBuffer()) } catch { throw new BadData() }
}

/** 随机生成主密钥，用同步密码加密后放进网盘。以后改密码不用重传数据。 */
export async function createVault(password: string): Promise<{ vault: Vault; keys: Keys }> {
  const master = crypto.getRandomValues(new Uint8Array(32))
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const id = randomId(16)
  const key = toBase64(await encrypt(await passwordKey(password, salt, iterations), master, id))
  return { vault: { format, id, salt: toBase64(salt), iterations, key }, keys: await keysFrom(master) }
}

export function readVault(bytes: Bytes): Vault {
  let value: Partial<Vault>
  try { value = JSON.parse(text(bytes)) } catch { throw new BadData() }
  const { id, iterations: rounds } = value ?? {}
  // 次数写在网盘里，过大会让浏览器长时间卡住。
  if (value?.format !== format || typeof id !== "string" || !Number.isInteger(rounds) || rounds! < 1000 || rounds! > 5_000_000) throw new BadData()
  return value as Vault
}

export async function openVault({ id, salt, iterations: rounds, key }: Vault, password: string): Promise<Keys> {
  const wrapping = await passwordKey(password, fromBase64(salt), rounds)
  const master = await decrypt(wrapping, fromBase64(key), id).catch(() => { throw new WrongPassword() })
  return keysFrom(master)
}

/** 先压缩再加密。label 是文件的位置，把一个文件换成另一个时解不开。 */
export async function seal(keys: Keys, label: string, content: string | Bytes) {
  const bytes = typeof content === "string" ? utf8(content) : content
  return encrypt(keys.data, await through(bytes, new CompressionStream("gzip")), label)
}
export async function open(keys: Keys, label: string, bytes: Bytes) {
  return through(await decrypt(keys.data, bytes, label), new DecompressionStream("gzip"))
}
export const openText = async (keys: Keys, label: string, bytes: Bytes) => text(await open(keys, label, bytes))

/** 由内容和主密钥算出编号。同样的内容编号相同，网盘方不能反推。 */
export async function nameOf(keys: Keys, content: string | Bytes) {
  const bytes = typeof content === "string" ? utf8(content) : content
  return hex(new Uint8Array(await subtle.sign("HMAC", keys.name, bytes)).slice(0, 16))
}

/** 只在本机比较内容有没有变，不上传。 */
export async function digest(content: string) {
  return hex(new Uint8Array(await subtle.digest("SHA-256", utf8(content))).slice(0, 16))
}
