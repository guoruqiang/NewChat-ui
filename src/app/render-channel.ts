// React 靠一条 MessageChannel 安排渲染。iOS Safari 的 MessageChannel 经过系统的网络进程，切到后台后这个进程可能被回收，
// 旧通道从此收不到消息，回答不再显示，刷新才恢复。React 会优先使用 setImmediate，这里给它一个没有回应就重建通道的版本。
// 必须排在 React 之前加载。
let port: MessagePort
let timer: ReturnType<typeof setTimeout> | undefined
let queue: (() => void)[] = []

function flush() {
  clearTimeout(timer)
  timer = undefined
  const tasks = queue
  queue = []
  tasks.forEach(run => run())
}

function connect() {
  const channel = new MessageChannel()
  channel.port1.onmessage = flush
  port = channel.port2
}

connect()
Object.assign(window, { setImmediate(run: () => void) {
  queue.push(run)
  port.postMessage(null)
  timer ??= setTimeout(() => {
    connect()
    flush()
  }, 200)
} })
// React 加载时已经记下它，其他库照旧。
queueMicrotask(() => { Reflect.deleteProperty(window, "setImmediate") })
