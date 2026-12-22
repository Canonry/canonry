import { preloadShellDetails } from '../src/App.js'
import { ProjectSetupTracker, SetupPage } from '../src/router/sections.js'

// router.load() already waits for the matched page and its project sections.
// These two extra components share /setup and are selected during render.
export async function preloadSetupShell() {
  await Promise.all([preloadShellDetails(), ProjectSetupTracker.preload?.(), SetupPage.preload?.()])
}
