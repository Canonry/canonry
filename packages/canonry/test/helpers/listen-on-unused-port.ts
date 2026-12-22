import { randomInt } from 'node:crypto'
import type { FastifyInstance } from 'fastify'

/**
 * Start a server that needs its own URL when it is built, so it cannot listen
 * on port 0. By default Linux, macOS and Windows hand out ports from 32768 up,
 * and Kubernetes uses 30000 to 32767. A port below those goes only to something
 * that asks for it by number, even while a fixture restarts. If it is taken,
 * close that server and build another on a new port, five times at most. Any
 * other error fails at once. No Vitest here: the gateway fixture runs without it.
 */
export async function listenOnUnusedPort(build: (port: number) => Promise<FastifyInstance>) {
  for (let attempt = 1; ; attempt++) {
    const port = randomInt(20_000, 30_000)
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
