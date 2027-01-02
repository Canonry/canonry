import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SkillsInstallSummary } from '../src/commands/skills.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

let tmpRoot: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-skills-cli-'))
})

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('canonry skills list', () => {
  it('lists bundled skills in text mode', async () => {
    const result = await invokeCli(['skills', 'list', '--format', 'text'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('Claude: .claude/skills/canonry/')
    expect(result.stdout).toContain('.codex/skills/aero')
  })

  it('emits structured JSON with --format json', async () => {
    const result = await invokeCli(['skills', 'list', '--format', 'json'])
    const parsed = parseJsonOutput(result.stdout) as {
      skills: Array<{ name: string; description: string; claudePath: string; codexPath: string }>
    }
    expect(parsed.skills.map(s => s.name).sort()).toEqual(['aero', 'canonry'])
    for (const skill of parsed.skills) {
      expect(skill.description.length).toBeGreaterThan(0)
      expect(skill.claudePath).toBe('.claude/skills/' + skill.name)
      expect(skill.codexPath).toBe('.codex/skills/' + skill.name)
    }
  })
})

describe('canonry skills install', () => {
  it('installs the two skills and reports their relative Codex links by default', async () => {
    const result = await invokeCli(['skills', 'install', '--dir', tmpRoot, '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    const summary = parseJsonOutput(result.stdout) as SkillsInstallSummary
    expect(summary.targetDir).toBe(tmpRoot)
    expect(summary.message).toContain('2 installed')
    expect(summary.message).toContain('2 linked')
    expect(summary.results).toHaveLength(4)
    for (const skill of ['canonry', 'aero']) {
      const dir = path.join(tmpRoot, '.claude', 'skills', skill)
      const link = path.join(tmpRoot, '.codex', 'skills', skill)
      expect(summary.results).toContainEqual(expect.objectContaining({ skill, client: 'claude', status: 'installed', targetPath: dir }))
      expect(summary.results).toContainEqual(expect.objectContaining({ skill, client: 'codex', status: 'linked', targetPath: link }))
      expect(fs.existsSync(path.join(dir, 'SKILL.md'))).toBe(true)
      expect(fs.readlinkSync(link)).toBe('../../.claude/skills/' + skill)
    }
  })

  it('installs both skill trees with references and no Codex links for --client claude', async () => {
    const result = await invokeCli(['skills', 'install', '--dir', tmpRoot, '--client', 'claude', '--format', 'text'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('2 installed')
    for (const skill of ['canonry', 'aero']) {
      const dir = path.join(tmpRoot, '.claude', 'skills', skill)
      expect(fs.existsSync(path.join(dir, 'SKILL.md'))).toBe(true)
      expect(fs.readdirSync(path.join(dir, 'references')).some(file => file.endsWith('.md'))).toBe(true)
    }
    expect(fs.existsSync(path.join(tmpRoot, '.codex'))).toBe(false)
  })

  it('errors with VALIDATION_ERROR for unknown skill names', async () => {
    const result = await invokeCli(['skills', 'install', 'nonexistent', '--dir', tmpRoot, '--format', 'json'])
    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as { error: { code: string } }
    expect(parsed.error.code).toBe('VALIDATION_ERROR')
  })
})
