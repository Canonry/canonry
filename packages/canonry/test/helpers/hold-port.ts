import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Server } from 'node:net'
import { pipeline } from 'node:stream'

/**
 * A loopback port for a server that must know its address before it starts. The port stays taken
 * until `close`, so no other process can get it before the server listens or while it restarts.
 * Set `server` and let it listen on any port: each connection made to this one is relayed to it.
 * The server accepts those itself, so its own `close` still waits for the open ones.
 */
export async function holdPort() {
  const held = {
    port: 0,
    server: undefined as Server | undefined,
    close: () => { listener.close() },
  }
  const listener = createServer({ allowHalfOpen: true, noDelay: true }, socket => {
    const address = held.server?.address() as AddressInfo | null | undefined
    if (!address) { socket.destroy(); return }
    const inner = connect({ port: address.port, host: '127.0.0.1', allowHalfOpen: true, noDelay: true })
    // An error on either side closes both.
    pipeline(socket, inner, socket, () => {})
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  held.port = (listener.address() as AddressInfo).port
  return held
}
