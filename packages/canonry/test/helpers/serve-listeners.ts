import { afterAll, beforeEach } from 'vitest'

// VM contexts share the host process. serveCommand registers shutdown
// handlers on every start and a crash monitor once per module instance.
export function useServeListenerCleanup() {
  const monitors = new Set(process.listeners('uncaughtExceptionMonitor'))
  afterAll(() => {
    for (const listener of process.listeners('uncaughtExceptionMonitor')) {
      if (!monitors.has(listener)) process.removeListener('uncaughtExceptionMonitor', listener)
    }
  })
  beforeEach(() => {
    const term = new Set(process.listeners('SIGTERM'))
    const interrupt = new Set(process.listeners('SIGINT'))
    return () => {
      for (const listener of process.listeners('SIGTERM')) if (!term.has(listener)) process.removeListener('SIGTERM', listener)
      for (const listener of process.listeners('SIGINT')) if (!interrupt.has(listener)) process.removeListener('SIGINT', listener)
    }
  })
}
