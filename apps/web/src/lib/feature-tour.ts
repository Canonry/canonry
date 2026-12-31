import { isEmbed, isPublicDemo } from '../api.js'

/** The project the tour opened for; null while it is closed. */
export interface FeatureTourProject {
  projectName: string
  domain: string
}

const SEEN_KEY = 'canonry:featureTourSeen'
let current: FeatureTourProject | null = null
/** Holds for this page load when the browser refuses storage. */
let seen = false
const listeners = new Set<() => void>()

function publish(next: FeatureTourProject | null) {
  current = next
  for (const listener of listeners) listener()
}

function alreadySeen(): boolean {
  if (seen) return true
  try { return window.localStorage.getItem(SEEN_KEY) !== null } catch { return false }
}

/** Opens the feature tour the first time this browser finishes or leaves setup, and never again. */
export function showFeatureTourOnce(project: FeatureTourProject): void {
  if (isEmbed() || isPublicDemo() || alreadySeen()) return
  seen = true
  try { window.localStorage.setItem(SEEN_KEY, '1') } catch { /* `seen` still holds. */ }
  publish(project)
}

export function closeFeatureTour(): void {
  publish(null)
}

export function readFeatureTour(): FeatureTourProject | null {
  return current
}

export function subscribeFeatureTour(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Only for tests: a fresh browser. */
export function resetFeatureTour(): void {
  seen = false
  current = null
}
