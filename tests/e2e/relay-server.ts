import type { Server } from "node:http"

const servers: Server[] = []
export function listen(server: Server) {
  servers.push(server)
  return new Promise<string>(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    if (address && typeof address !== "string") resolve("http://127.0.0.1:" + address.port)
  }))
}
export function closeServers() {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() }
}
