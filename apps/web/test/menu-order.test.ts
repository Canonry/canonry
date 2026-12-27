import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  DEFAULT_MAIN_MENU,
  DEFAULT_MORE_MENU,
  MENU_CHANGE_EVENT,
  MENU_STORAGE_KEY,
  menuOf,
  readMenuOrder,
  resetMenuOrder,
  subscribeMenuOrder,
  writeMenuOrder,
} from '../src/lib/menu-order.js'

const ADMIN_AVAILABLE_KEYS = [
  ...DEFAULT_MAIN_MENU,
  ...DEFAULT_MORE_MENU,
  'settings',
] as const

const VIEWER_AVAILABLE_KEYS = [
  ...DEFAULT_MAIN_MENU,
  ...DEFAULT_MORE_MENU.filter(key => key !== 'journeys'),
] as const

const EMBED_AVAILABLE_KEYS = [
  'overview',
  'agent-readiness',
  'search-console',
  'activity',
  'traffic',
  'seo-data',
  'local',
  'backlinks',
  'history',
  'settings',
] as const

describe('menu-order', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  test('returns null for empty or corrupt storage values and resolves to defaults', () => {
    expect(readMenuOrder()).toBeNull()
    expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder())).toEqual({
      main: [...DEFAULT_MAIN_MENU],
      more: [...DEFAULT_MORE_MENU],
      settings: 'settings',
    })

    const corruptValues = [
      '',
      '   ',
      '{not-valid-json',
      '[]',
      'null',
      '"overview"',
      JSON.stringify({ main: [123], more: [] }),
      JSON.stringify({ main: ['overview'] }),
      'not-a-json-or-pipe-value',
      'a|b|c',
    ]

    for (const raw of corruptValues) {
      window.localStorage.setItem(MENU_STORAGE_KEY, raw)
      expect(readMenuOrder()).toBeNull()
      expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder())).toEqual({
        main: [...DEFAULT_MAIN_MENU],
        more: [...DEFAULT_MORE_MENU],
        settings: 'settings',
      })
    }
  })

  test('drops disallowed keys such as journeys for viewers and restores them when available for admins', () => {
    writeMenuOrder({
      main: ['overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors'],
      more: ['journeys', 'agent-readiness', 'conversions', 'local', 'backlinks', 'history'],
    })

    const saved = readMenuOrder()
    expect(saved).not.toBeNull()

    expect(menuOf(VIEWER_AVAILABLE_KEYS, saved)).toEqual({
      main: ['overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors'],
      more: ['agent-readiness', 'conversions', 'local', 'backlinks', 'history'],
      settings: null,
    })

    // When a viewer saves their menu, journeys is absent from storage,
    // and an admin later gets journeys appended back in its default bucket.
    writeMenuOrder({
      main: ['overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors'],
      more: ['agent-readiness', 'conversions', 'local', 'backlinks', 'history'],
    })

    expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder())).toEqual({
      main: ['overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors'],
      more: ['agent-readiness', 'conversions', 'local', 'backlinks', 'history', 'journeys'],
      settings: 'settings',
    })
  })

  test('filters a full saved order down to an embed subset cleanly', () => {
    writeMenuOrder({
      main: ['queries', 'competitors', 'traffic', 'overview', 'seo-data', 'search-console', 'activity'],
      more: ['journeys', 'conversions', 'agent-readiness', 'local', 'backlinks', 'history'],
    })

    expect(menuOf(EMBED_AVAILABLE_KEYS, readMenuOrder())).toEqual({
      main: ['traffic', 'overview', 'seo-data', 'search-console', 'activity'],
      more: ['agent-readiness', 'local', 'backlinks', 'history'],
      settings: 'settings',
    })

    const restrictedEmbed = ['overview', 'seo-data', 'client-queries']
    expect(menuOf(restrictedEmbed, readMenuOrder())).toEqual({
      main: ['overview', 'seo-data'],
      more: ['client-queries'],
      settings: null,
    })
  })

  test('appends newly introduced available tabs to their default bucket without losing saved order', () => {
    // Simulate a saved order created before `opportunities` and `traffic` (main) and `backlinks` (more) existed.
    const olderSaved = {
      main: ['queries', 'overview', 'seo-data', 'search-console', 'activity', 'competitors'],
      more: ['history', 'agent-readiness', 'conversions', 'local', 'journeys'],
    }

    expect(menuOf(ADMIN_AVAILABLE_KEYS, olderSaved)).toEqual({
      main: ['queries', 'overview', 'seo-data', 'search-console', 'activity', 'competitors', 'opportunities', 'traffic'],
      more: ['history', 'agent-readiness', 'conversions', 'local', 'journeys', 'backlinks'],
      settings: 'settings',
    })

    // A brand-new key not in either default constant is still preserved and never dropped.
    expect(menuOf([...ADMIN_AVAILABLE_KEYS, 'brand-pulse'], olderSaved)).toEqual({
      main: ['queries', 'overview', 'seo-data', 'search-console', 'activity', 'competitors', 'opportunities', 'traffic'],
      more: ['history', 'agent-readiness', 'conversions', 'local', 'journeys', 'backlinks', 'brand-pulse'],
      settings: 'settings',
    })
  })

  test('preserves reordered items, cross-bucket moves, and deduplicates saved keys', () => {
    writeMenuOrder({
      main: ['agent-readiness', 'overview', 'overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic'],
      more: ['competitors', 'agent-readiness', 'conversions', 'local', 'journeys', 'backlinks', 'history'],
    })

    expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder())).toEqual({
      main: ['agent-readiness', 'overview', 'opportunities', 'queries', 'seo-data', 'search-console', 'activity', 'traffic'],
      more: ['competitors', 'conversions', 'local', 'journeys', 'backlinks', 'history'],
      settings: 'settings',
    })
  })

  test('always pins settings last and never allows it into main or more', () => {
    const tampered = {
      main: ['settings', 'overview', 'opportunities', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors', 'queries'],
      more: ['agent-readiness', 'settings', 'conversions', 'local', 'journeys', 'backlinks', 'history'],
    }

    const resolved = menuOf(ADMIN_AVAILABLE_KEYS, tampered)
    expect(resolved.settings).toBe('settings')
    expect(resolved.main).not.toContain('settings')
    expect(resolved.more).not.toContain('settings')
    expect(resolved).toEqual({
      main: [...DEFAULT_MAIN_MENU],
      more: [...DEFAULT_MORE_MENU],
      settings: 'settings',
    })

    expect(menuOf(VIEWER_AVAILABLE_KEYS, tampered).settings).toBeNull()
  })

  test('writeMenuOrder and resetMenuOrder notify subscribers immediately and restore defaults', () => {
    const listener = vi.fn()
    const eventSpy = vi.fn()
    window.addEventListener(MENU_CHANGE_EVENT, eventSpy)
    const unsubscribe = subscribeMenuOrder(listener)

    writeMenuOrder({
      main: ['queries', 'overview', 'seo-data', 'search-console', 'activity', 'traffic', 'competitors'],
      more: ['agent-readiness', 'conversions', 'local', 'journeys', 'backlinks', 'history'],
    })

    expect(listener).toHaveBeenCalledTimes(1)
    expect(eventSpy).toHaveBeenCalledTimes(1)
    expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder()).main[0]).toBe('queries')

    // Cross-tab storage event for canonry:menu notifies subscriber; unrelated keys do not.
    window.dispatchEvent(new StorageEvent('storage', { key: 'canonry:theme', storageArea: window.localStorage }))
    expect(listener).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new StorageEvent('storage', { key: MENU_STORAGE_KEY, storageArea: window.localStorage }))
    expect(listener).toHaveBeenCalledTimes(2)

    resetMenuOrder()
    expect(listener).toHaveBeenCalledTimes(3)
    expect(window.localStorage.getItem(MENU_STORAGE_KEY)).toBeNull()
    expect(readMenuOrder()).toBeNull()
    expect(menuOf(ADMIN_AVAILABLE_KEYS, readMenuOrder())).toEqual({
      main: [...DEFAULT_MAIN_MENU],
      more: [...DEFAULT_MORE_MENU],
      settings: 'settings',
    })

    unsubscribe()
    window.removeEventListener(MENU_CHANGE_EVENT, eventSpy)

    writeMenuOrder({ main: ['queries'], more: [] })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  test('handles blocked localStorage gracefully without throwing', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeMenuOrder(listener)

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })

    expect(readMenuOrder()).toBeNull()
    expect(() => writeMenuOrder({ main: ['overview'], more: [] })).not.toThrow()
    expect(() => resetMenuOrder()).not.toThrow()
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
  })
})
