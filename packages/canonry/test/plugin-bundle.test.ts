import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const pluginRoot = path.join(repoRoot, 'plugins', 'canonry')
const managedSkills = ['aero', 'canonry']

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

interface VersionManifest {
  version: string
}

interface PluginManifest extends VersionManifest {
  name: string
  skills: string
  mcpServers: string
}

interface PortablePluginManifest extends VersionManifest {
  $schema: string
  name: string
}

interface CodexMarketplace {
  plugins: Array<{ name: string; source: { path: string } }>
}

interface ClaudeMarketplace {
  plugins: Array<{ name: string; source: string }>
}

interface RemoteMcp {
  mcpServers: {
    canonry: {
      url: string
      type?: string
      oauth?: { clientId?: string }
      extensions?: { 'com.openai'?: { auth?: { client?: { clientId?: string } } } }
    }
  }
}

function readSkillFrontmatter(skillDir: string): Record<string, unknown> {
  const body = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')
  const match = /^---\n([\s\S]*?)\n---/.exec(body)
  expect(match, `${skillDir}/SKILL.md frontmatter`).not.toBeNull()
  return parse(match![1]!) as Record<string, unknown>
}

describe('native Canonry plugin bundle', () => {
  it('declares compatible portable and client manifests', () => {
    const portableManifest = readJson<PortablePluginManifest>(path.join(pluginRoot, 'plugin.json'))
    const codexManifest = readJson<PluginManifest>(path.join(pluginRoot, '.codex-plugin', 'plugin.json'))
    const claudeManifest = readJson<PluginManifest>(path.join(pluginRoot, '.claude-plugin', 'plugin.json'))

    expect(portableManifest.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
    expect(portableManifest.name).toBe('canonry')
    expect(Object.keys(portableManifest).sort()).toEqual([
      '$schema',
      'author',
      'description',
      'extensions',
      'homepage',
      'keywords',
      'license',
      'name',
      'repository',
      'version',
    ])
    expect(codexManifest.name).toBe('canonry')
    expect(claudeManifest.name).toBe('canonry')
    expect(codexManifest.skills).toBe('./skills/')
    expect(claudeManifest.skills).toBe('./skills/')
    expect(codexManifest.mcpServers).toBe('./.mcp.json')
    expect(claudeManifest.mcpServers).toBe('./.mcp.json')
    const sharedFields = ['name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords']
    for (const field of sharedFields) {
      const portableValue = (portableManifest as unknown as Record<string, unknown>)[field]
      expect((codexManifest as unknown as Record<string, unknown>)[field]).toEqual(portableValue)
      expect((claudeManifest as unknown as Record<string, unknown>)[field]).toEqual(portableValue)
    }
  })

  it('bundles Agent Skills-compliant frontmatter', () => {
    const allowedFields = new Set([
      'name',
      'description',
      'license',
      'compatibility',
      'metadata',
      'allowed-tools',
    ])

    for (const skill of managedSkills) {
      const frontmatter = readSkillFrontmatter(path.join(pluginRoot, 'skills', skill))
      expect(frontmatter.name).toBe(skill)
      expect(skill).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
      expect(skill).not.toContain('--')
      expect(skill.length).toBeLessThanOrEqual(64)
      expect(typeof frontmatter.description).toBe('string')
      expect((frontmatter.description as string).length).toBeGreaterThan(0)
      expect((frontmatter.description as string).length).toBeLessThanOrEqual(1024)
      expect(Object.keys(frontmatter).every((field) => allowedFields.has(field))).toBe(true)
      for (const field of ['license', 'allowed-tools']) {
        if (frontmatter[field] !== undefined) expect(typeof frontmatter[field]).toBe('string')
      }
      if (frontmatter.compatibility !== undefined) {
        expect(typeof frontmatter.compatibility).toBe('string')
        expect((frontmatter.compatibility as string).length).toBeLessThanOrEqual(500)
      }
      if (frontmatter.metadata !== undefined) {
        expect(frontmatter.metadata).not.toBeNull()
        expect(Array.isArray(frontmatter.metadata)).toBe(false)
        expect(typeof frontmatter.metadata).toBe('object')
        expect(Object.values(frontmatter.metadata as Record<string, unknown>)
          .every((value) => typeof value === 'string')).toBe(true)
      }
    }
  })

  it('launches only the installed canonry-mcp binary and embeds no credentials', () => {
    const portableMcp = readJson<unknown>(path.join(pluginRoot, 'mcp.json'))
    const legacyMcp = readJson<unknown>(path.join(pluginRoot, '.mcp.json'))
    expect(portableMcp).toEqual({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        canonry: {
          type: 'stdio',
          command: 'canonry-mcp',
          args: [],
        },
      },
    })
    expect(legacyMcp).toEqual({
      mcpServers: {
        canonry: {
          command: 'canonry-mcp',
          args: [],
        },
      },
    })
    expect(JSON.stringify([portableMcp, legacyMcp])).not.toMatch(/cnry_[a-z0-9]+/i)
    expect(JSON.stringify([portableMcp, legacyMcp])).not.toMatch(/api[_-]?key/i)
  })

  it('publishes matching repository marketplaces for both clients', () => {
    const codexMarketplace = readJson<CodexMarketplace>(path.join(repoRoot, '.agents', 'plugins', 'marketplace.json'))
    const claudeMarketplace = readJson<ClaudeMarketplace>(path.join(repoRoot, '.claude-plugin', 'marketplace.json'))
    const listed = [
      ['canonry', './plugins/canonry'],
      ['canonry-remote', './plugins/canonry-remote'],
    ]
    expect(codexMarketplace.plugins.map(plugin => [plugin.name, plugin.source.path])).toEqual(listed)
    expect(claudeMarketplace.plugins.map(plugin => [plugin.name, plugin.source])).toEqual(listed)
  })

  it('connects the Claude Code remote adapter to the same gateway with its own public client', () => {
    const remoteRoot = path.join(repoRoot, 'plugins', 'canonry-remote')
    const portable = readJson<VersionManifest>(path.join(remoteRoot, 'plugin.json'))
    const claude = readJson<VersionManifest & { name: string; mcpServers: string }>(path.join(remoteRoot, '.claude-plugin', 'plugin.json'))
    const openaiServer = readJson<RemoteMcp>(path.join(remoteRoot, 'mcp.json')).mcpServers.canonry
    const claudeServer = readJson<RemoteMcp>(path.join(remoteRoot, '.mcp.json')).mcpServers.canonry
    expect(claude.name).toBe('canonry-remote')
    expect(claude.version).toBe(portable.version)
    expect(claude.mcpServers).toBe('./.mcp.json')
    // Claude Code names streamable HTTP `http`, and it receives the code on a loopback
    // port, which the HTTPS-only ChatGPT client cannot register.
    expect(claudeServer.type).toBe('http')
    expect(claudeServer.url).toBe(openaiServer.url)
    expect(claudeServer.oauth?.clientId).toBeTruthy()
    expect(claudeServer.oauth?.clientId).not.toBe(openaiServer.extensions?.['com.openai']?.auth?.client?.clientId)
    expect(JSON.stringify(claudeServer)).not.toMatch(/secret|cnry_[a-z0-9]+|api[_-]?key/i)
  })

  it('documents native initialization and operator approval boundaries', () => {
    const pluginReadme = fs.readFileSync(path.join(pluginRoot, 'README.md'), 'utf8')
    const operatorSkill = fs.readFileSync(path.join(pluginRoot, 'skills', 'canonry', 'SKILL.md'), 'utf8')
    expect(pluginReadme).toContain('cnry bootstrap')
    expect(pluginReadme).toContain('Provider credentials are optional')
    expect(pluginReadme).not.toContain('cnry init --skip-skills --skip-mcp')
    expect(operatorSkill).toContain('canonry_help')
    expect(operatorSkill).toContain('Host-native skills are optional upgrades')
    expect(operatorSkill).toContain('obtain approval covering its')
    expect(operatorSkill).not.toContain('Runtime Preflight')
  })

  it('requires Hermes approval for write-capable tools on the bundled server', () => {
    const manifest = readJson<{ extensions: Record<string, unknown> }>(path.join(pluginRoot, 'plugin.json'))
    expect(manifest.extensions['com.nousresearch.hermes']).toEqual({
      servers: { canonry: { trust: 'untrusted' } },
    })
  })
})
