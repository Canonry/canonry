import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { ProjectNote, ProjectNotesListResponse } from '@canonry/canonry-contracts'
import type { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { invokeCli } from './cli-test-utils.js'
import { startServer } from './helpers/cli-server.js'

// `canonry notes` and the note tools against a real server. A note stays with
// the team unless the caller says the client may see it.

describe('team notes for agents', () => {
  let client: ApiClient

  startServer(async context => {
    client = context.client
    await client.putProject('harbor', { displayName: 'Harbor Dental', canonicalDomain: 'harbor-dental.example', country: 'US', language: 'en' })
  })

  it('adds, lists, edits and deletes notes from the command line', async () => {
    const added = await invokeCli(['notes', 'add', 'harbor', 'New pricing page', '--date', '2026-10-14', '--format', 'json'])
    expect(added.exitCode).toBeUndefined()
    const note = JSON.parse(added.stdout) as ProjectNote
    expect(note).toMatchObject({ occurredOn: '2026-10-14', body: 'New pricing page', clientVisible: false })
    expect((await invokeCli(['notes', 'add', 'harbor', 'Launch day', '--date', '2026-10-20', '--client-visible'])).stdout).toContain('shown in client view')

    const list = JSON.parse((await invokeCli(['notes', 'list', 'harbor', '--format', 'json'])).stdout) as ProjectNotesListResponse
    expect(list.notes.map(item => item.body)).toEqual(['Launch day', 'New pricing page'])
    const bodies = async (...flags: string[]) =>
      (JSON.parse((await invokeCli(['notes', 'list', 'harbor', ...flags, '--format', 'json'])).stdout) as ProjectNotesListResponse).notes.map(item => item.body)
    expect(await bodies('--client-visible')).toEqual(['Launch day'])
    expect(await bodies('--internal')).toEqual(['New pricing page'])
    expect(await bodies('--until', '2026-10-14')).toEqual(['New pricing page'])

    // An edit changes only what it names.
    const edited = await invokeCli(['notes', 'edit', 'harbor', note.id, '--text', 'New pricing pages', '--format', 'json'])
    expect(JSON.parse(edited.stdout)).toMatchObject({ id: note.id, occurredOn: '2026-10-14', body: 'New pricing pages', clientVisible: false })

    expect(JSON.parse((await invokeCli(['notes', 'delete', 'harbor', note.id, '--format', 'json'])).stdout)).toEqual({ id: note.id, deleted: true })
    expect((await invokeCli(['notes', 'delete', 'harbor', note.id])).exitCode).toBe(1)
    expect((await client.listProjectNotes('harbor')).notes.map(item => item.body)).toEqual(['Launch day'])
  })

  it('refuses unclear requests without writing', async () => {
    for (const args of [
      ['add', 'harbor'],
      ['add', 'harbor', 'New', 'pricing', 'page'],
      ['add', 'harbor', 'New pricing page', '--date', 'yesterday'],
      ['edit', 'harbor', 'note-1'],
      ['edit', 'harbor', 'note-1', '--client-visible', '--internal'],
    ]) {
      expect((await invokeCli(['notes', ...args])).exitCode, args.join(' ')).toBe(1)
    }
    expect((await client.listProjectNotes('harbor')).notes).toEqual([])
  })

  it('gives an agent the same notes, and hides them from clients until told otherwise', async () => {
    const server = createCanonryMcpServer({ scope: 'read-write', tiers: ['core', 'monitoring'], clientFactory: () => client })
    const mcp = new Client({ name: 'notes-test', version: '1' }, { capabilities: {} })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await mcp.connect(clientTransport)
    onTestFinished(async () => { await mcp.close(); await server.close() })
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await mcp.callTool({ name, arguments: { project: 'harbor', ...args } })
      expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false)
      return result.structuredContent
    }

    const note = await call('canonry_note_add', { occurredOn: '2026-10-14', body: 'New pricing page' }) as ProjectNote
    expect(note.clientVisible).toBe(false)
    expect(await call('canonry_note_update', { noteId: note.id, occurredOn: '2026-10-15' })).toMatchObject({ body: 'New pricing page', occurredOn: '2026-10-15', clientVisible: false })
    expect(await call('canonry_notes_list', { clientVisible: true })).toEqual({ notes: [] })
    expect(await call('canonry_note_update', { noteId: note.id, clientVisible: true })).toMatchObject({ clientVisible: true })
    expect(await call('canonry_notes_list', {})).toEqual(await client.listProjectNotes('harbor'))
    expect(await call('canonry_note_delete', { noteId: note.id })).toEqual({ id: note.id, deleted: true })
    expect((await client.listProjectNotes('harbor')).notes).toEqual([])
  })
})
