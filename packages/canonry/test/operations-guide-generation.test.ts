import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { buildMcpAgentTools, type AgentMcpAdapterContext } from '../src/agent/mcp-to-agent-tool.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const moduleUrl = new URL('../../../scripts/sync-agent-operations.mjs', import.meta.url).href
interface MirroredReference { source: string; target: string; description?: string; into?: 'canonry' }
const { renderAgentOperations, AERO_MIRRORED_REFERENCES, CANONRY_MIRRORED_REFERENCES, renderMirroredReference } = await import(moduleUrl) as {
  renderAgentOperations(source: string): { generated: string; skillMarkdown: string; aeroReferenceMarkdown: string }
  AERO_MIRRORED_REFERENCES: MirroredReference[]
  CANONRY_MIRRORED_REFERENCES: MirroredReference[]
  renderMirroredReference(reference: MirroredReference, body: string): string
}
const source = fs.readFileSync(path.join(root, 'docs/agent-operations/v1.md'), 'utf8')

it('reproduces the checked-in runtime and native skill exactly', () => {
  const rendered = renderAgentOperations(source)
  expect(fs.readFileSync(path.join(root, 'packages/canonry/src/mcp/operations-guide.generated.ts'), 'utf8')).toBe(rendered.generated)
  expect(fs.readFileSync(path.join(root, 'skills/canonry/SKILL.md'), 'utf8')).toBe(rendered.skillMarkdown)
  expect(fs.readFileSync(path.join(root, 'skills/aero/references/agent-operations.md'), 'utf8')).toBe(rendered.aeroReferenceMarkdown)
  // Aero-only framing reaches Aero's copy and nothing external hosts read.
  expect(rendered.aeroReferenceMarkdown).toContain('**Built-in Aero:**')
  for (const external of [source, rendered.skillMarkdown, rendered.generated]) {
    expect(external).not.toContain('Built-in Aero')
  }
})

it("names, in Aero's preface, each tool the guide offers that built-in Aero cannot call", () => {
  const aero = renderAgentOperations(source).aeroReferenceMarkdown
  // Aero's copy is its preface, then the guide from its title on.
  const guideStart = aero.indexOf('\n# ') + 1
  const preface = aero.slice(0, guideStart)
  const offered = new Set(aero.slice(guideStart).match(/\bcanonry_[a-z][a-z_]*[a-z]\b/g))
  const client = {} as AgentMcpAdapterContext['client']
  const catalog = new Set(buildMcpAgentTools(canonryMcpTools, { client, projectName: 'demo' }).map(tool => tool.name))
  const unavailable = [...offered].filter(name => !catalog.has(name))
  expect(unavailable).toEqual(expect.arrayContaining(['canonry_help', 'canonry_provider_test']))
  for (const name of unavailable) expect(preface, name).toContain(`\`${name}\``)
})

it('refuses unsupported versions and initialization text too large for the shared entry point', () => {
  expect(() => renderAgentOperations(source.replace('guideVersion: v1', 'guideVersion: v2'))).toThrow('supported version')
  expect(() => renderAgentOperations(source.replace('initialize: |', `initialize: |\n  ${'x'.repeat(2048)}`))).toThrow('under 2KB')
})

it('mirrors Canonry references Aero needs into its own references folder', () => {
  expect(AERO_MIRRORED_REFERENCES.length).toBeGreaterThan(0)
  for (const reference of AERO_MIRRORED_REFERENCES) {
    const body = fs.readFileSync(path.join(root, reference.source), 'utf8')
    const mirrored = fs.readFileSync(path.join(root, reference.target), 'utf8')
    expect(mirrored).toBe(renderMirroredReference(reference, body))
    // Aero lists a doc by its frontmatter; the body is the Canonry source verbatim.
    expect(mirrored.startsWith(`---\nname: ${path.basename(reference.target, '.md')}\ndescription: `)).toBe(true)
    expect(mirrored.endsWith(body)).toBe(true)
    // Every mirrored reference is listed in the Canonry skill and in Aero's table.
    expect(fs.readFileSync(path.join(root, 'skills/canonry/SKILL.md'), 'utf8')).toContain(`(references/${path.basename(reference.source)})`)
    expect(fs.readFileSync(path.join(root, 'skills/aero/SKILL.md'), 'utf8')).toContain(`\`references/${path.basename(reference.target)}\``)
  }
})

it('copies the Aero playbooks the Canonry skill links to, so a Canonry-only install has every linked file', () => {
  expect(CANONRY_MIRRORED_REFERENCES.length).toBeGreaterThan(0)
  for (const reference of CANONRY_MIRRORED_REFERENCES) {
    const body = fs.readFileSync(path.join(root, reference.source), 'utf8')
    const mirrored = fs.readFileSync(path.join(root, reference.target), 'utf8')
    expect(mirrored).toBe(renderMirroredReference(reference, body))
    // No Aero frontmatter; a note says where the playbooks it names live.
    expect(mirrored.startsWith(`<!-- Generated from ${reference.source} by pnpm guide:sync. Do not edit. -->`)).toBe(true)
    expect(mirrored).toContain('cnry skills install aero')
    expect(mirrored.endsWith(body.replace(/^---\n[\s\S]*?\n---\n+/, ''))).toBe(true)
    expect(mirrored).not.toContain('\nname: getting-started\n')
  }
  // `cnry skills install canonry` copies only skills/canonry, so every relative link must stay inside it.
  const skillDir = path.join(root, 'skills/canonry')
  const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')
  const links = [...skill.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]!)
    .filter(href => !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#'))
  expect(links).toEqual(expect.arrayContaining([
    'references/getting-started.md', 'references/canonry-cli.md', 'references/server-side-traffic.md',
  ]))
  for (const href of links) {
    const resolved = path.resolve(skillDir, href.split('#')[0]!)
    expect(resolved.startsWith(skillDir + path.sep), href).toBe(true)
    expect(fs.existsSync(resolved), href).toBe(true)
  }
})
