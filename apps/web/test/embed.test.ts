// @vitest-environment node

import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  effectiveEmbedProjectTabs,
  embedQueryLimit,
  embedTabToRemember,
  embedTabToRestore,
  embedViewIdForPath,
  embedThemeStyle,
  embedThemeMode,
  filterEmbedProjectTabs,
  isEmbedProjectTabAllowed,
  resolveEmbedProjectTab,
  resolveProjectPageTab,
} from '../src/embed.js'
import { getEmbedConfig, isDashboardManagedSweeps, isDashboardManagedRunKind } from '../src/api.js'

describe('embedViewIdForPath', () => {
  it('maps known route prefixes to coarse view ids', () => {
    expect(embedViewIdForPath('/')).toBe('overview')
    expect(embedViewIdForPath('/projects')).toBe('projects')
    expect(embedViewIdForPath('/projects/project_citypoint')).toBe('project')
    expect(embedViewIdForPath('/projects/project_citypoint/search-console')).toBe('project')
    expect(embedViewIdForPath('/runs/')).toBe('runs')
    expect(embedViewIdForPath('/traffic')).toBe('traffic')
    expect(embedViewIdForPath('/traffic/acme/src_1')).toBe('traffic')
    expect(embedViewIdForPath('/backlinks')).toBe('backlinks')
    expect(embedViewIdForPath('/settings')).toBe('settings')
    expect(embedViewIdForPath('/setup')).toBe('setup')
    expect(embedViewIdForPath('/whatever')).toBe('other')
  })
})

describe('embedThemeStyle', () => {
  it('maps only supported color keys, even when host and prototype keys have valid values', () => {
    expect(embedThemeStyle({
      bg: '#0af', fg: 'rgb(10, 20, 30)', accent: '#2563eb',
      surface: '#000', border: '#111', font: 'Inter', constructor: '#fff', toString: '#fff',
    })).toEqual({
      '--canonry-embed-bg': '#0af',
      '--canonry-embed-fg': 'rgb(10, 20, 30)',
      '--color-link': '#2563eb',
    })
  })

  it('drops unsafe colors and font overrides while preserving the other valid colors', () => {
    expect(embedThemeStyle({
      bg: 'red; } body { display: none }', fg: 'expression(alert(1))',
      accent: 'url(https://evil.example)', font: 'Inter"; } body{display:none',
    })).toEqual({})
    expect(embedThemeStyle({ bg: 'hsl(200, 50%, 50%)', fg: 'url(x)' })).toEqual({
      '--canonry-embed-bg': 'hsl(200, 50%, 50%)',
    })
    expect(embedThemeStyle(undefined)).toEqual({})
  })
})

describe('embedThemeMode', () => {
  it('returns the validated mode or undefined', () => {
    expect(embedThemeMode({ mode: 'light' })).toBe('light')
    expect(embedThemeMode({ mode: 'dark' })).toBe('dark')
    expect(embedThemeMode({ mode: 'sepia' })).toBeUndefined()
    expect(embedThemeMode({})).toBeUndefined()
    expect(embedThemeMode(undefined)).toBeUndefined()
  })
})

describe('getEmbedConfig', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('disables embedding and managed runs outside the browser', () => {
    expect(getEmbedConfig()).toBeNull()
    expect(isDashboardManagedSweeps()).toBe(false)
    expect(isDashboardManagedRunKind('site-audit')).toBe(false)
  })

  it('accepts only an explicitly enabled embed block in the browser', () => {
    vi.stubGlobal('window', { __CANONRY_CONFIG__: {} })
    expect(getEmbedConfig()).toBeNull()
    vi.stubGlobal('window', { __CANONRY_CONFIG__: { embed: { enabled: false } } })
    expect(getEmbedConfig()).toBeNull()
    vi.stubGlobal('window', { __CANONRY_CONFIG__: { embed: { enabled: true, views: ['overview'] } } })
    expect(getEmbedConfig()).toEqual({ enabled: true, views: ['overview'] })
  })
})

describe('project navigation and direct links', () => {
  it('distinguishes an operator with no restrictions from an embed with no explicit grant', () => {
    const operator = effectiveEmbedProjectTabs(null)
    expect(operator).toBeUndefined()
    expect(isEmbedProjectTabAllowed('portfolio', operator)).toBe(true)
    expect(resolveProjectPageTab('conversions', null)).toBe('conversions')

    const defaults = effectiveEmbedProjectTabs({})
    expect(defaults).toEqual(expect.arrayContaining(['overview', 'search-console', 'agent-readiness']))
    expect(defaults).not.toContain('technical-aeo')
    expect(isEmbedProjectTabAllowed('portfolio', defaults)).toBe(false)
    expect(resolveEmbedProjectTab('conversions', defaults)).toBe('overview')
  })

  it('keeps the overview wire id and resolves a retired Agent Readiness grant in host order', () => {
    const host = { projectTabs: [' Technical-AEO ', 'portfolio', 'overview', 'agent-readiness', 'conversions', 'unknown', 'activity'] }
    const allowed = effectiveEmbedProjectTabs(host)
    expect(allowed).toEqual(['agent-readiness', 'overview', 'activity'])
    expect(isEmbedProjectTabAllowed('overview', allowed)).toBe(true)
    expect(isEmbedProjectTabAllowed('ai-visibility', allowed)).toBe(false)
    expect(isEmbedProjectTabAllowed('technical-aeo', allowed)).toBe(false)
    expect(isEmbedProjectTabAllowed('agent-readiness', allowed)).toBe(true)
    expect(resolveEmbedProjectTab('agent-readiness', allowed)).toBe('agent-readiness')
    expect(resolveEmbedProjectTab('backlinks', allowed)).toBe('overview')
    expect(resolveProjectPageTab('agent-readiness', { projectTabs: ['technical-aeo'] })).toBe('agent-readiness')
  })

  it('falls back to the first permitted tab, or overview when no configured tab is safe', () => {
    expect(resolveProjectPageTab('backlinks', { projectTabs: ['agent-readiness', 'activity'] })).toBe('agent-readiness')
    const invalid = effectiveEmbedProjectTabs({ projectTabs: ['portfolio', 'unknown'] })
    expect(invalid).toEqual(['overview'])
    expect(resolveEmbedProjectTab('portfolio', invalid)).toBe('overview')
    expect(resolveEmbedProjectTab('portfolio', [])).toBe('overview')
  })

  it('keeps retired Report grants closed even beside a valid or renamed tab', () => {
    expect(filterEmbedProjectTabs(['report'])).toEqual([])
    expect(filterEmbedProjectTabs(['overview', 'report'])).toEqual([])
    expect(filterEmbedProjectTabs(['technical-aeo', 'REPORT'])).toEqual([])
  })
})

describe('embedQueryLimit', () => {
  it('reads a positive whole limit from the grant and nothing else', () => {
    expect(embedQueryLimit({ queries: { limit: 10 } })).toBe(10)
    for (const embed of [null, undefined, {}, { queries: {} }, { queries: { limit: 0 } }, { queries: { limit: 2.5 } }, { queries: { limit: '10' } }]) {
      expect(embedQueryLimit(embed as never)).toBeUndefined()
    }
  })
})

describe('resolveProjectPageTab', () => {
  it('opens the client Queries tab only under the grant', () => {
    expect(resolveProjectPageTab('client-queries', { queries: { limit: 10 } })).toBe('client-queries')
    // An embed without the grant falls back like any hidden tab, even if it lists the key.
    expect(resolveProjectPageTab('client-queries', { projectTabs: ['overview', 'client-queries'] })).toBe('overview')
    expect(resolveProjectPageTab('client-queries', { projectTabs: ['agent-readiness'] })).toBe('agent-readiness')
    expect(resolveProjectPageTab('client-queries', { projectTabs: ['technical-aeo'] })).toBe('agent-readiness')
    // Operators have no client Queries tab; theirs is the operator Queries tab.
    expect(resolveProjectPageTab('client-queries', null)).toBe('queries')
  })

  it('leaves every other tab to the embed allowlist', () => {
    expect(resolveProjectPageTab('agent-readiness', { projectTabs: ['overview'] })).toBe('overview')
    expect(resolveProjectPageTab('agent-readiness', null)).toBe('agent-readiness')
  })
})

describe('embed tab memory', () => {
  it('remembers project tabs and forgets on the first tab', () => {
    expect(embedTabToRemember('/projects/summit/client-queries')).toBe('/projects/summit/client-queries')
    expect(embedTabToRemember('/projects/summit/agent-readiness/')).toBe('/projects/summit/agent-readiness')
    expect(embedTabToRemember('/projects/summit')).toBeNull()
    expect(embedTabToRemember('/projects/summit/properties/north')).toBeNull()
    expect(embedTabToRemember('/settings')).toBeNull()
  })

  it('reopens a remembered tab only when a reload lands on the same project', () => {
    expect(embedTabToRestore('/projects/summit', '/projects/summit/client-queries')).toBe('/projects/summit/client-queries')
    expect(embedTabToRestore('/projects/summit/', '/projects/summit/client-queries')).toBe('/projects/summit/client-queries')
    expect(embedTabToRestore('/projects/other', '/projects/summit/client-queries')).toBeNull()
    expect(embedTabToRestore('/projects/summit/agent-readiness', '/projects/summit/client-queries')).toBeNull()
    expect(embedTabToRestore('/projects/summit', null)).toBeNull()
    expect(embedTabToRestore('/projects/summit', '/projects/summit/../settings')).toBeNull()
  })
})
