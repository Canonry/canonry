import { describe, expect, it } from 'vitest'
import {
  classifySkillFile,
  coerceSkillManifest,
  formatCanonryPluginUpdateHint,
  formatCanonryPluginVersionMismatch,
  SKILL_MANIFEST_FILENAME,
} from '../src/skills.js'

describe('skill manifest', () => {
  it('protects a local edit when the installed file has no recorded hash', () => {
    expect(SKILL_MANIFEST_FILENAME).toBe('.canonry-skill-manifest.json')
    const manifest = coerceSkillManifest({ skill: 'aero', version: '1', files: {} })
    expect(classifySkillFile({ bundledHash: 'new', installedHash: 'mine', manifestHash: manifest!.files['SKILL.md'] })).toBe('edited')
  })

  it('preserves a well-formed manifest and accepts an empty file map', () => {
    const manifest = { skill: 'aero', version: '1.2.3', files: { 'SKILL.md': 'abc' } }
    expect(coerceSkillManifest(manifest)).toEqual({ skill: 'aero', version: '1.2.3', files: { 'SKILL.md': 'abc' } })
    // An empty files map is still a valid manifest.
    expect(coerceSkillManifest({ skill: 'aero', version: '1', files: {} })).toEqual({ skill: 'aero', version: '1', files: {} })
  })

  it('returns null for anything without a files object', () => {
    expect(coerceSkillManifest(null)).toBeNull()
    expect(coerceSkillManifest(undefined)).toBeNull()
    expect(coerceSkillManifest(42)).toBeNull()
    expect(coerceSkillManifest('{"files":{}}')).toBeNull()
    expect(coerceSkillManifest({ skill: 'aero', version: '1' })).toBeNull()
    expect(coerceSkillManifest({ files: null })).toBeNull()
  })
})

describe('Canonry plugin version copy', () => {
  it('names the plugin host without implying the host app version', () => {
    expect(formatCanonryPluginVersionMismatch({
      mismatchedClients: ['claude-code'],
      verifiedClientVersions: { 'claude-code': '4.129.0' },
      runningVersion: '5.3.1',
    })).toBe('the Canonry plugin for Claude Code (v4.129.0) does not match this Canonry v5.3.1')
    expect(formatCanonryPluginUpdateHint(['claude-code'])).toBe('Update or reinstall `canonry@canonry` in Claude Code.')
  })

  it('joins two stale clients without a trailing Oxford comma', () => {
    expect(formatCanonryPluginVersionMismatch({
      mismatchedClients: ['claude-code', 'codex'],
      verifiedClientVersions: { 'claude-code': '1.0.0', codex: '1.0.1' },
      runningVersion: '2.0.0',
    })).toBe('the Canonry plugin for Claude Code (v1.0.0) and the Canonry plugin for Codex (v1.0.1) do not match this Canonry v2.0.0')
    expect(formatCanonryPluginUpdateHint(['claude-code', 'codex'])).toBe('Update or reinstall `canonry@canonry` in Claude Code and Codex.')
  })
})
