// jsdom 没有 Web Locks。只实现本项目用到的独占锁、共享锁、ifAvailable、steal、signal 和 query。
type Waiter = { shared: boolean; grant(): void }
type Holder = { stolen: boolean; reject(reason: unknown): void }
type Options = { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal; mode?: string }

export function installLocks() {
  const held = new Map<string, { shared: boolean; count: number; queue: Waiter[]; holders: Set<Holder> }>()
  async function request(name: string, ...rest: unknown[]) {
    const run = rest.at(-1) as (lock: object | null) => unknown
    const { ifAvailable, steal, signal, mode } = (rest.length > 1 ? rest[0] : {}) as Options
    const shared = mode === "shared"
    signal?.throwIfAborted()
    const state = held.get(name)
    if (!state) held.set(name, { shared, count: 1, queue: [], holders: new Set() })
    else if (shared && state.shared && !state.queue.length) state.count++
    else if (ifAvailable) return run(null)
    else if (steal) {
      // 原持有者的请求报错，但它的回调不会停下。
      for (const holder of state.holders) {
        holder.stolen = true
        holder.reject(new DOMException("stolen", "AbortError"))
      }
      state.holders.clear()
      Object.assign(state, { shared, count: 1 })
    } else await new Promise<void>((grant, reject) => {
      const waiter = { shared, grant }
      state.queue.push(waiter)
      signal?.addEventListener("abort", () => {
        if (!state.queue.includes(waiter)) return
        state.queue.splice(state.queue.indexOf(waiter), 1)
        reject(signal.reason)
      })
    })
    let holder!: Holder
    const stolen = new Promise<never>((_, reject) => { holder = { stolen: false, reject } })
    const current = held.get(name)!
    current.holders.add(holder)
    try { return await Promise.race([run({ name }), stolen]) } finally {
      if (!holder.stolen) {
        current.holders.delete(holder)
        if (!--current.count) {
          const next = current.queue.shift()
          if (next) {
            Object.assign(current, { shared: next.shared, count: 1 })
            next.grant()
          } else held.delete(name)
        }
      }
    }
  }
  const query = async () => ({ held: [...held.keys()].map(name => ({ name })), pending: [] })
  const locks = { request, query }
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks })
  return { held, locks, remove: () => Reflect.deleteProperty(navigator, "locks") }
}
