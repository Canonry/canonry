import { DecompressionStream, ReadableStream, TextDecoderStream, TransformStream, WritableStream } from 'node:stream/web'
import { configure, getConfig } from '@testing-library/react'

// Vitest gives each jsdom VM Node's Request and Response but leaves out
// their stream constructors. File uploads and streamed responses need the
// same native implementations (including for instanceof checks).
for (const [name, value] of Object.entries({ DecompressionStream, ReadableStream, TextDecoderStream, TransformStream, WritableStream })) {
  if (!(name in globalThis)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

// TanStack Router resets the viewport after navigation. jsdom has no layout
// and its scrollTo only emits a diagnostic. Vitest discards this window per file.
if ('jsdom' in globalThis) window.scrollTo = () => undefined

/**
 * `findBy*` / `waitFor` default to giving up after 1s. Under the root
 * aggregate run (`pnpm test` / `pnpm verify`, 1,000+ files across every
 * package in one process) a render can legitimately take longer than that,
 * which surfaced as "Unable to find role=..." failures that pass on their
 * own. A longer ceiling only costs time when a query is already failing.
 */
configure(({ getElementError }) => ({
  asyncUtilTimeout: 5_000,
  getElementError(message, container) {
    // waitFor (including findBy*) signals retries with this internal flag.
    // Skip serializing the whole page on each miss. The timeout handler
    // calls getElementError again outside the retry to include the DOM.
    // If the flag disappears, keep Testing Library's default diagnostics.
    const config = getConfig()
    if (message && '_disableExpensiveErrorDiagnostics' in config && config._disableExpensiveErrorDiagnostics === true) {
      const error = new Error(message)
      error.name = 'TestingLibraryElementError'
      return error
    }
    return getElementError(message, container)
  },
}))
