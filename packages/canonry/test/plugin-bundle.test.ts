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
  it('points each native client at its bundled skills and argument-free MCP launch', () => {
    // plugin:check enforces shared metadata, stdio command, Hermes approval and adapter parity.
    for (const client of ['.codex-plugin', '.claude-plugin']) {
      const manifest = readJson<{ skills: string; mcpServers: string }>(path.join(pluginRoot, client, 'plugin.json'))
      expect(manifest.skills).toBe('./skills/')
      expect(manifest.mcpServers).toBe('./.mcp.json')
    }
    const server = readJson<{ mcpServers: { canonry: unknown } }>(path.join(pluginRoot, '.mcp.json'))
    expect(server.mcpServers.canonry).toEqual({ command: 'canonry-mcp', args: [] })
    // Hermes runs write-capable tools without asking unless the server is declared untrusted.
    const portable = readJson<{ extensions: Record<string, { servers: Record<string, { trust: string }> }> }>(path.join(pluginRoot, 'plugin.json'))
    expect(portable.extensions['com.nousresearch.hermes']!.servers).toEqual({ canonry: { trust: 'untrusted' } })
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
})
