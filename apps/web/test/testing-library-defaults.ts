import { configure, getConfig } from '@testing-library/react'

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
