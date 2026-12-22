import { describe, it, expect } from 'vitest'
import { resolveEmbedConfig, unsupportedEmbedProjectTabs } from '../src/embed.js'
import type { CanonryConfig } from '../src/config.js'

function baseConfig(embed?: CanonryConfig['embed']): CanonryConfig {
  return {
    apiUrl: 'http://localhost:4100',
    database: '/tmp/test.db',
    apiKey: 'cnry_test',
    ...(embed ? { embed } : {}),
  }
}

describe('resolveEmbedConfig', () => {
  it.each([[['report']], [['report', 'overview']], [['technical-aeo', 'REPORT']]])(
    'rejects retired Report tabs in an enabled config: %j',
    (projectTabs) => {
      expect(() => resolveEmbedConfig({}, baseConfig({ enabled: true, projectTabs })))
        .toThrow('The report embed tab has been retired')
    },
  )

  it('rejects a retired Report tab from the environment but permits an explicit replacement', () => {
    const config = baseConfig({ enabled: true, projectTabs: ['report'] })
    expect(() => resolveEmbedConfig({ CANONRY_EMBED_PROJECT_TABS: 'report,overview' }, config))
      .toThrow('The report embed tab has been retired')
    expect(resolveEmbedConfig({ CANONRY_EMBED_PROJECT_TABS: 'overview' }, config).projectTabs)
      .toEqual(['overview'])
    expect(resolveEmbedConfig({ CANONRY_EMBED: 'false' }, config).enabled).toBe(false)
  })

  it('defaults only enabled installs to overview and leaves their views unrestricted', () => {
    expect(resolveEmbedConfig({}, baseConfig())).toEqual({ enabled: false, allowedOrigins: [] })
    expect(resolveEmbedConfig({ CANONRY_EMBED: '1' }, baseConfig())).toEqual({
      enabled: true, allowedOrigins: [], projectTabs: ['overview'],
    })
  })

  it('honors saved values when overrides are absent and an empty enable flag falls back', () => {
    const config = baseConfig({
      enabled: true, allowOrigins: ['https://A.example/', 'bogus', 'https://b.example'],
      projectTabs: ['overview', 'technical-aeo'], theme: { accent: '#0af' },
    })
    expect(resolveEmbedConfig({}, config)).toEqual({
      enabled: true, allowedOrigins: ['https://a.example', 'https://b.example'],
      projectTabs: ['overview', 'agent-readiness'], theme: { accent: '#0af' },
    })
    expect(resolveEmbedConfig({ CANONRY_EMBED: '' }, config).enabled).toBe(true)
  })

  it('replaces saved settings with normalized environment lists', () => {
    const config = baseConfig({
      enabled: false, allowOrigins: ['https://config.example'],
      views: ['settings'], projectTabs: ['overview', 'backlinks'],
    })
    expect(resolveEmbedConfig({}, config).enabled).toBe(false)
    expect(resolveEmbedConfig({
      CANONRY_EMBED: 'TRUE', CANONRY_EMBED_ORIGINS: 'https://env.example',
      CANONRY_EMBED_VIEWS: 'Overview, project  runs',
      CANONRY_EMBED_PROJECT_TABS: 'Overview, technical-aeo  Overview Agent-Readiness',
    }, config)).toEqual({
      enabled: true, allowedOrigins: ['https://env.example'],
      views: ['overview', 'project', 'runs'], projectTabs: ['overview', 'agent-readiness'],
    })
  })

  it('clears origins, views and tab grants when their overrides are blank', () => {
    const config = baseConfig({
      enabled: true, allowOrigins: ['https://config.example'],
      views: ['settings'], projectTabs: ['agent-readiness'],
    })
    expect(resolveEmbedConfig({
      CANONRY_EMBED_ORIGINS: '', CANONRY_EMBED_VIEWS: '   ', CANONRY_EMBED_PROJECT_TABS: '   ',
    }, config)).toEqual({ enabled: true, allowedOrigins: [], projectTabs: ['overview'] })
    expect(resolveEmbedConfig({ CANONRY_EMBED: '0' }, config).enabled).toBe(false)
  })
})

describe('unsupportedEmbedProjectTabs', () => {
  it('returns tab names that have no server-side read classifier', () => {
    expect(unsupportedEmbedProjectTabs(['overview', 'agent-readiness', 'report', 'backlinks', 'local'])).toEqual([
      'report',
      'backlinks',
      'local',
    ])
  })
})
