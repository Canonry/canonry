import { createServer, type AddressInfo, type Server } from 'node:net'

/**
 * A loopback port for a server that must know its address before it starts. The port stays taken
 * until `close`, so no other process can get it before the server listens or while it restarts.
 * Set `server` and let it listen on any port: it receives each connection made to this one.
 */
export async function holdPort() {
  const held = {
    port: 0,
    server: undefined as Server | undefined,
    close: () => { listener.close() },
  }
  // The socket options of an HTTP server's own listener.
  const listener = createServer({ allowHalfOpen: true, noDelay: true }, socket => {
    if (held.server?.listening) held.server.emit('connection', socket)
    else socket.destroy()
  })
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  held.port = (listener.address() as AddressInfo).port
  return held
}
