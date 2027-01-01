export const MENU_STORAGE_KEY = 'canonry:menu'
export const MENU_CHANGE_EVENT = 'canonry:menu-change'

export const DEFAULT_MAIN_MENU = [
  'overview',
  'seo-data',
  'search-console',
  'agent-readiness',
  'activity',
  'traffic',
  'competitors',
  'queries',
] as const

export const DEFAULT_MORE_MENU = [
  'opportunities',
  'conversions',
  'local',
  'journeys',
  'backlinks',
  'history',
] as const

export interface SavedMenuOrder {
  main: readonly string[]
  more: readonly string[]
}

export interface ResolvedMenuOrder {
  main: string[]
  more: string[]
  settings: string | null
}

const DEFAULT_MAIN_SET: ReadonlySet<string> = new Set(DEFAULT_MAIN_MENU)

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function parseSavedMenuOrder(raw: string | null): SavedMenuOrder | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const record = parsed as Record<string, unknown>
      if (!isStringArray(record.main) || !isStringArray(record.more)) return null
      return {
        main: record.main.map(item => item.trim()).filter(Boolean),
        more: record.more.map(item => item.trim()).filter(Boolean),
      }
    } catch {
      return null
    }
  }

  if (trimmed.includes('|')) {
    const parts = trimmed.split('|')
    if (parts.length !== 2) return null
    const parseList = (part: string) => part.split(',').map(item => item.trim()).filter(Boolean)
    return {
      main: parseList(parts[0] ?? ''),
      more: parseList(parts[1] ?? ''),
    }
  }

  return null
}

function dispatchMenuOrderChange(): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent(MENU_CHANGE_EVENT))
  } catch {
    // Ignore environments without CustomEvent support.
  }
}

/**
 * Merge a saved menu order against the keys currently available to this surface/role.
 * Preserves valid saved order and bucket placement, drops unknown or disallowed keys,
 * appends newly added available keys to their default bucket (`main` vs `more`), and
 * pins `'settings'` separately so it is always last and never movable.
 */
export function menuOf(
  availableKeys: readonly string[],
  saved?: SavedMenuOrder | null,
): ResolvedMenuOrder {
  const settings = availableKeys.includes('settings') ? 'settings' : null
  const availableConfigurable: string[] = []
  const allowedSet = new Set<string>()
  for (const key of availableKeys) {
    if (key === 'settings' || allowedSet.has(key)) continue
    allowedSet.add(key)
    availableConfigurable.push(key)
  }

  const main: string[] = []
  const more: string[] = []
  const seen = new Set<string>()

  if (saved) {
    for (const key of saved.main) {
      if (allowedSet.has(key) && !seen.has(key)) {
        seen.add(key)
        main.push(key)
      }
    }
    for (const key of saved.more) {
      if (allowedSet.has(key) && !seen.has(key)) {
        seen.add(key)
        more.push(key)
      }
    }
  }

  for (const key of DEFAULT_MAIN_MENU) {
    if (allowedSet.has(key) && !seen.has(key)) {
      seen.add(key)
      main.push(key)
    }
  }

  for (const key of DEFAULT_MORE_MENU) {
    if (allowedSet.has(key) && !seen.has(key)) {
      seen.add(key)
      more.push(key)
    }
  }

  for (const key of availableConfigurable) {
    if (!seen.has(key)) {
      seen.add(key)
      if (DEFAULT_MAIN_SET.has(key)) {
        main.push(key)
      } else {
        more.push(key)
      }
    }
  }

  return { main, more, settings }
}

export function readMenuOrder(): SavedMenuOrder | null {
  if (typeof window === 'undefined') return null
  try {
    return parseSavedMenuOrder(window.localStorage.getItem(MENU_STORAGE_KEY))
  } catch {
    return null
  }
}

export function writeMenuOrder(order: SavedMenuOrder): void {
  if (typeof window === 'undefined') return
  const payload: SavedMenuOrder = {
    main: [...order.main],
    more: [...order.more],
  }
  try {
    window.localStorage.setItem(MENU_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Storage may be blocked; same-tab listeners still receive the change event.
  }
  dispatchMenuOrderChange()
}

export function resetMenuOrder(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(MENU_STORAGE_KEY)
  } catch {
    // Storage may be blocked; same-tab listeners still receive the change event.
  }
  dispatchMenuOrderChange()
}

export function subscribeMenuOrder(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onMenuChange = () => {
    listener()
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== MENU_STORAGE_KEY && event.key !== null) return
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return
    } catch {
      return
    }
    listener()
  }
  window.addEventListener(MENU_CHANGE_EVENT, onMenuChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(MENU_CHANGE_EVENT, onMenuChange)
    window.removeEventListener('storage', onStorage)
  }
}
