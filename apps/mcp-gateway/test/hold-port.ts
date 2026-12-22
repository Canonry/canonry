import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:net'

/**
 * Hold a port for a gateway, which needs its own URL when it is built, so it
 * cannot listen on port 0. `gateway.server.listen(held)` takes the open port
 * over, so nothing else can have it in between. From then on, closing `held`
 * stops the gateway. By default Linux, macOS and Windows hand out ports from
 * 32768 up, and Kubernetes uses 30000 to 32767. A port below those goes only
 * to something that asks for it by number, even while a test restarts its
 * gateway. If it is taken, try another, five tries at most. Any other error
 * fails at once. `port` is the first one to try.
 */
export async function holdPort(port = randomInt(20_000, 30_000)): Promise<{ held: Server; port: number }> {
  for (let attempt = 1; ; attempt++) {
    const held = createServer()
    try {
      await once(held.listen(port, '127.0.0.1'), 'listening')
      return { held, port }
    } catch (error) {
      if (attempt === 5 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      port = randomInt(20_000, 30_000)
    }
  }
}
