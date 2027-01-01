// 合并规则。只处理数据，不访问网络和本机存储。同样的两份内容，不论在哪台设备上合并，结果都相同。

/** 每台设备改过几次。用来判断两份内容是先后关系，还是各改各的。 */
export type Vector = Record<string, number>

export function compare(a: Vector, b: Vector): "same" | "after" | "before" | "apart" {
  let more = false
  let less = false
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[id] ?? 0, b[id] ?? 0]
    if (x > y) more = true
    if (x < y) less = true
  }
  return more ? less ? "apart" : "after" : less ? "before" : "same"
}

export function join(a: Vector, b: Vector): Vector {
  const out = { ...a }
  for (const [id, count] of Object.entries(b)) out[id] = Math.max(out[id] ?? 0, count)
  return out
}

/** 小字段的值和修改时间。 */
export type Fields = Record<string, [value: unknown, time: number]>
type Status = { type: string } | undefined
export type Item = { parentId: string | null; message: { id: string; role: string; createdAt: string; status?: Status } }
type Version = { text: string; created: number }
export type FileValue = { id: string; name: string; messageId: string; versions: Version[]; group?: string; review?: { revision: number }; copiedFrom?: unknown }
/** 原始文件。内容另存一份，这里只有说明和编号。 */
export type OriginalRef = { sha256: string; name: string; type: string; size: number; addedAt: number; origin?: string; generated?: true; data: { $file: string } }
export type ThreadValue = { fields: Fields; headId: string | null; messages: Item[]; artifacts?: FileValue[]; files?: OriginalRef[] }
/** 项目、页面和记忆。at 是修改时间。 */
export type PlainValue = { at: number; data: Record<string, unknown>; files?: OriginalRef[] }

/** 按键名排序后转成文字，内容相同则文字相同。值为 undefined 的项不写出。 */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item)
}
const later = <T>(a: T, b: T) => stable(a) >= stable(b) ? a : b

// 父消息总在子消息前面，其余按时间排列，两台设备得到同样的顺序。
export function inOrder(items: Item[]): Item[] {
  const byId = new Map(items.map(item => [item.message.id, item]))
  const sorted = [...items].sort((a, b) => Date.parse(a.message.createdAt) - Date.parse(b.message.createdAt) ||
    (a.message.id < b.message.id ? -1 : 1))
  const out = new Map<string, Item>()
  for (const item of sorted) {
    const chain: Item[] = []
    const visited = new Set<string>()
    for (let next: Item | undefined = item; next && !out.has(next.message.id) && !visited.has(next.message.id);
      next = next.parentId === null ? undefined : byId.get(next.parentId)) {
      visited.add(next.message.id)
      chain.push(next)
    }
    for (const next of chain.reverse()) out.set(next.message.id, next)
  }
  return [...out.values()]
}

export function isAncestor(items: readonly { parentId: string | null; message: { id: string } }[], id: string | null | undefined, of: string | null | undefined) {
  if (!id) return true
  const parents = new Map(items.map(item => [item.message.id, item.parentId]))
  const visited = new Set<string>()
  for (let next = of; next && !visited.has(next); next = parents.get(next)) {
    if (next === id) return true
    visited.add(next)
  }
  return false
}

// 同一条回答在一台设备上中断、在另一台上补全时，用完整的。
function better(a: Item, b: Item) {
  const done = (item: Item) => !item.message.status || item.message.status.type === "complete"
  if (done(a) !== done(b)) return done(a) ? a : b
  const [x, y] = [stable(a).length, stable(b).length]
  return x === y ? later(a, b) : x > y ? a : b
}

function mergeFields(a: Fields, b: Fields): Fields {
  const out: Fields = {}
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[name], b[name]]
    out[name] = !x ? y : !y ? x : x[1] === y[1] ? later(x, y) : x[1] > y[1] ? x : y
  }
  return out
}

const sameName = (a: FileValue, b: FileValue) => a.group === b.group && a.name.toLowerCase() === b.name.toLowerCase()

// 成果的版本只追加。两边从同一版各自往下改时，较晚的留在原处，另一份存成副本。
function mergeFiles(a: FileValue[] = [], b: FileValue[] = []) {
  const out = new Map(a.map(file => [file.id, file]))
  const copies: FileValue[] = []
  for (const file of b) {
    const mine = out.get(file.id)
    if (!mine || stable(mine) === stable(file)) {
      out.set(file.id, file)
      continue
    }
    const [short, long] = mine.versions.length <= file.versions.length ? [mine, file] : [file, mine]
    const grown = short.versions.every((version, i) => stable(version) === stable(long.versions[i]))
    if (grown) {
      const decided = (mine.review?.revision ?? 0) === (file.review?.revision ?? 0) ? later(mine, file)
        : (mine.review?.revision ?? 0) > (file.review?.revision ?? 0) ? mine : file
      out.set(file.id, { ...long, review: decided.review })
      continue
    }
    const time = (item: FileValue) => item.versions.at(-1)!.created
    const winner = time(mine) === time(file) ? later(mine, file) : time(mine) > time(file) ? mine : file
    const loser = winner === mine ? file : mine
    out.set(file.id, winner)
    copies.push({ ...loser, id: loser.id + "-" + time(loser).toString(36), copiedFrom: undefined })
  }
  const list = [...out.values(), ...copies.filter(copy => !out.has(copy.id))].sort((x, y) => x.id < y.id ? -1 : 1)
  // 两台设备各自新建了同名文件，或多了一份副本时，后面的加上序号。
  const named: FileValue[] = []
  for (const file of list) {
    let next = file
    for (let n = 2; named.some(other => sameName(other, next)); n++) next = { ...file, name: file.name.replace(/(?=\.[^.]*$)/, "-" + n) }
    named.push(next)
  }
  return named.length ? named : undefined
}

export function mergeThreads(a: ThreadValue, b: ThreadValue): ThreadValue {
  const items = new Map(a.messages.map(item => [item.message.id, item]))
  for (const item of b.messages) {
    const mine = items.get(item.message.id)
    items.set(item.message.id, mine ? better(mine, item) : item)
  }
  const messages = inOrder([...items.values()])
  const time = (id: string | null) => Date.parse(items.get(id ?? "")?.message.createdAt ?? "") || 0
  // 一边是接着另一边问的，就停在更后面那条。各问各的，停在较晚的那条，另一条是旁边的分支。
  const head = isAncestor(messages, a.headId, b.headId) ? b.headId : isAncestor(messages, b.headId, a.headId) ? a.headId
    : time(a.headId) === time(b.headId) ? later(a.headId, b.headId) : time(a.headId) > time(b.headId) ? a.headId : b.headId
  const originals = new Map<string, OriginalRef>()
  for (const file of [...a.files ?? [], ...b.files ?? []]) originals.set(file.sha256, later(originals.get(file.sha256) ?? file, file))
  const files = [...originals.values()].sort((x, y) => x.sha256 < y.sha256 ? -1 : 1)
  return { fields: mergeFields(a.fields, b.fields), headId: head, messages,
    artifacts: mergeFiles(a.artifacts, b.artifacts), files: files.length ? files : undefined }
}

/** 返回较晚的一份。两边的正文不同时，另一份作为冲突副本返回。 */
export function mergePlain(a: PlainValue, b: PlainValue, content: (data: PlainValue["data"]) => unknown) {
  const winner = a.at === b.at ? later(a, b) : a.at > b.at ? a : b
  const loser = winner === a ? b : a
  return { value: winner, copy: stable(content(a.data)) === stable(content(b.data)) ? undefined : loser }
}
