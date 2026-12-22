import { once } from 'node:events'
import net from 'node:net'
import type { FastifyInstance } from 'fastify'

/**
 * Start a server that needs its own URL when it is built, so it cannot listen
 * on port 0. Anything on the machine can take the port before `listen`: then
 * close that server and build another on a new port, five times at most. Any
 * other error fails at once. No Vitest here: the gateway fixture runs without it.
 */
export async function listenOnUnusedPort(build: (port: number) => Promise<FastifyInstance>) {
  for (let attempt = 1; ; attempt++) {
    const reservation = net.createServer().listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const { port } = reservation.address() as net.AddressInfo
    await once(reservation.close(), 'close')
    const app = await build(port)
    try {
      await app.listen({ host: '127.0.0.1', port })
      return { app, port }
    } catch (error) {
      await app.close()
      if (attempt === 5 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    }
  }
}
