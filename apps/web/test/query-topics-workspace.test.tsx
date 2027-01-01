import React from 'react'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  normalizeQueryText,
  queryTopicDtoSchema,
  queryTopicListDtoSchema,
  queryTrackingWorkspaceResponseSchema,
} from '@canonry/canonry-contracts'

import { QueriesSection } from '../src/components/project/DiscoverySection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  resetToasts()
})

const AT = '2026-12-01T10:00:00.000Z'
const VERSION = `qtw_${'a'.repeat(64)}`

interface TopicState { id: string; name: string; queries: string[] }
interface Call { method: string; path: string; body?: Record<string, unknown> }

const TRACKED = ['Therapy near me', 'Couples therapy', 'Walk-in clinic hours', 'Best clinic for kids']

function initialTopics(): TopicState[] {
  return [
    { id: 'topic-therapy', name: 'Therapy', queries: ['Couples therapy', 'Therapy near me'] },
    { id: 'topic-urgent-care', name: 'Urgent care', queries: ['Walk-in clinic hours'] },
    { id: 'topic-pediatrics', name: 'Pediatrics', queries: [] },
  ]
}

function workspace(mode: 'simple' | 'advanced' = 'simple', awaiting: readonly string[] = []) {
  return queryTrackingWorkspaceResponseSchema.parse({
    mode, workspaceVersion: VERSION, active: null, defaultContexts: [], targets: [], groups: [], markets: [],
    savedSources: { research: [], discovery: [] },
    tracked: TRACKED.map(text => ({
      queryId: `q-${text.toLowerCase().replace(/[^a-z]+/g, '-')}`,
      queryText: text,
      normalizedText: normalizeQueryText(text),
      provenance: null,
      ...(awaiting.includes(text) ? { state: 'awaiting-sweep', lastMeasuredAt: null } : { state: 'tracked', lastMeasuredAt: AT }),
      assignments: [],
    })),
  })
}

/** A fake topics API that keeps state, so a read after a write sees it. */
function installTopicsApi({ mode = 'simple', topics = initialTopics(), awaiting = [], refuse }: {
  mode?: 'simple' | 'advanced'
  topics?: TopicState[]
  /** Queries no sweep has checked yet; the rest were measured at AT. */
  awaiting?: readonly string[]
  refuse?: (call: Call) => Response | undefined
} = {}) {
  const state = topics.map(topic => ({ ...topic, queries: [...topic.queries] }))
  const calls: Call[] = []
  const topicDto = (topic: TopicState, index: number) => queryTopicDtoSchema.parse({
    id: topic.id, name: topic.name, description: null, sortOrder: index, queries: [...topic.queries], createdAt: AT, updatedAt: AT,
  })
  const list = () => queryTopicListDtoSchema.parse({
    project: 'demo',
    topics: state.map(topicDto),
    unassigned: TRACKED.filter(query => !state.some(topic => topic.queries.includes(query))),
  })
  const restore = mockFetch((url, init) => {
    const path = new URL(url).pathname
    const method = init?.method ?? 'GET'
    const call: Call = { method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) }
    calls.push(call)
    if (path === '/api/v1/projects/demo/query-tracking' && method === 'GET') return jsonResponse(workspace(mode, awaiting))
    if (path === '/api/v1/projects/demo/measurement-query-templates') return jsonResponse({ templates: [] })
    const refusal = refuse?.(call)
    if (refusal) return refusal
    if (path === '/api/v1/projects/demo/topics' && method === 'GET') return jsonResponse(list())
    if (path === '/api/v1/projects/demo/topics' && method === 'POST') {
      const topic = { id: `topic-${state.length + 1}`, name: String(call.body!.name), queries: [] }
      state.push(topic)
      return jsonResponse(topicDto(topic, state.length - 1), 201)
    }
    const one = path.match(/^\/api\/v1\/projects\/demo\/topics\/([^/]+)$/)
    if (one && method === 'PATCH') {
      const topic = state.find(entry => entry.id === one[1])!
      topic.name = String(call.body!.name)
      return jsonResponse(topicDto(topic, state.indexOf(topic)))
    }
    if (one && method === 'DELETE') {
      const index = state.findIndex(entry => entry.id === one[1])
      const [deleted] = state.splice(index, 1)
      return jsonResponse({ project: 'demo', deleted: { id: deleted!.id, name: deleted!.name }, unassigned: deleted!.queries })
    }
    if (path === '/api/v1/projects/demo/topic-assignments' && method === 'PUT') {
      const queries = call.body!.queries as string[]
      for (const topic of state) topic.queries = topic.queries.filter(query => !queries.includes(query))
      const target = state.find(entry => entry.id === call.body!.topic)
      if (target) target.queries.push(...queries)
      return jsonResponse({ project: 'demo', topic: target ? { id: target.id, name: target.name } : null, changed: queries.map(query => ({ query, from: null })), unchanged: [] })
    }
    throw new Error(`Unexpected fetch: ${method} ${path}`)
  })
  onTestFinished(restore)
  return calls
}

function renderQueries({ viewer = false }: { viewer?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const section = (
    <QueryClientProvider client={queryClient}>
      <QueriesSection
        projectName="demo"
        queryWorkspace="tracked"
        selection={{ measurementScope: 'project', queryClass: 'all' }}
        onSelectionChange={vi.fn()}
        onTrackingQueryIdChange={vi.fn()}
      />
    </QueryClientProvider>
  )
  render(viewer ? <AccountProvider account={{ name: 'viewer', role: 'viewer' }}>{section}</AccountProvider> : section)
  return queryClient
}

/** Each topic's heading and the queries under it, in table order. */
function groups(): Array<{ heading: string; queries: string[] }> {
  const table = screen.getByRole('table')
  return [...table.querySelectorAll('tbody')].map(body => ({
    heading: body.querySelector('.tracking-topic-heading th')?.textContent ?? '',
    queries: [...body.querySelectorAll('td.tracking-query-cell')].map(cell => cell.textContent ?? ''),
  }))
}

async function groupedTable() {
  await screen.findByRole('rowheader', { name: /^Therapy/ })
  return screen.getByRole('table')
}

describe('Tracked queries by topic', () => {
  test('groups a Simple project’s queries under their topics in the API’s order, then Unassigned', async () => {
    installTopicsApi()
    renderQueries()
    await groupedTable()

    expect(groups().map(group => group.queries)).toEqual([
      ['Therapy near me', 'Couples therapy'],
      ['Walk-in clinic hours'],
      [],
      ['Best clinic for kids'],
    ])
    expect(groups().map(group => group.heading)).toEqual([
      expect.stringMatching(/^Therapy2 queries/),
      expect.stringMatching(/^Urgent care1 query/),
      expect.stringMatching(/^PediatricsNo queries/),
      'Unassigned1 query',
    ])
    expect(screen.getByText('No queries yet. Use Move on a query to add it here.')).toBeTruthy()
  })

  test('shows a measurement every query shares once, beside the count', async () => {
    installTopicsApi({ awaiting: TRACKED })
    renderQueries()
    await groupedTable()
    expect(screen.queryByRole('columnheader', { name: 'Measurement' })).toBeNull()
    expect(screen.getByText('4 queries').parentElement!.textContent).toBe('4 queries, all Awaiting check for current setup')
    expect(screen.getAllByText('Awaiting check for current setup')).toHaveLength(1)
  })

  test('shows each row’s measurement when they differ, a measured row by its day alone', async () => {
    installTopicsApi({ awaiting: ['Walk-in clinic hours'] })
    renderQueries()
    await groupedTable()
    expect(screen.getByRole('columnheader', { name: 'Measurement' })).toBeTruthy()
    expect(screen.getByText('4 queries').parentElement!.textContent).toBe('4 queries')
    const row = (query: string) => screen.getByText(query).closest('tr')!
    expect(within(row('Walk-in clinic hours')).getByText('Awaiting check for current setup')).toBeTruthy()
    expect(within(row('Therapy near me')).queryByText('Measured')).toBeNull()
    expect(row('Therapy near me').querySelector('time')?.getAttribute('dateTime')).toBe(AT)
  })

  test('a viewer sees the groups but no way to change them', async () => {
    const calls = installTopicsApi()
    renderQueries({ viewer: true })
    await groupedTable()

    expect(groups()).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'New topic' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull()
    expect(screen.queryByRole('combobox', { name: /to a topic$/ })).toBeNull()
    expect(screen.getByText('No queries in this topic yet.')).toBeTruthy()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  })

  test('an Advanced portfolio reads no topics and keeps its flat table', async () => {
    const calls = installTopicsApi({ mode: 'advanced' })
    renderQueries()
    await screen.findByText('Therapy near me')

    expect(calls.some(call => call.path.endsWith('/topics'))).toBe(false)
    expect(screen.queryByRole('button', { name: 'New topic' })).toBeNull()
    expect(document.querySelector('.tracking-topic-heading')).toBeNull()
  })

  test('without topics the table stays flat and a writer can make the first one', async () => {
    const calls = installTopicsApi({ topics: [] })
    renderQueries()
    await screen.findByText('Therapy near me')
    expect(document.querySelector('.tracking-topic-heading')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'New topic' }))
    const name = screen.getByRole('textbox', { name: 'Topic name' })
    expect(document.activeElement).toBe(name)
    fireEvent.change(name, { target: { value: '  Urgent care ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create topic' }))

    await screen.findByRole('rowheader', { name: /^Urgent care/ })
    expect(calls.filter(call => call.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/projects/demo/topics', body: { name: 'Urgent care' } }])
    expect(screen.queryByRole('form', { name: 'New topic' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New topic' }))
    expect(getToasts().map(toast => toast.title)).toContain('Topic created')
    expect(groups().map(group => group.heading)).toEqual([expect.stringMatching(/^Urgent careNo queries/), 'Unassigned4 queries'])
  })

  test('a refused name stays in the form with the API’s reason', async () => {
    const calls = installTopicsApi({
      refuse: call => call.method === 'POST'
        ? jsonResponse({ error: { code: 'VALIDATION_ERROR', message: '"Unassigned" is reserved for queries without a topic' } }, 400)
        : undefined,
    })
    renderQueries()
    await groupedTable()
    fireEvent.click(screen.getByRole('button', { name: 'New topic' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Topic name' }), { target: { value: 'unassigned' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create topic' }))

    expect((await screen.findByRole('alert')).textContent).toBe('"Unassigned" is reserved for queries without a topic')
    expect(screen.getByRole('form', { name: 'New topic' })).toBeTruthy()
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Topic name' }), { key: 'Escape' })
    expect(screen.queryByRole('form', { name: 'New topic' })).toBeNull()
  })

  test('renames a topic in place and returns focus to Rename', async () => {
    const calls = installTopicsApi()
    renderQueries()
    await groupedTable()

    fireEvent.click(screen.getByRole('button', { name: 'Rename Therapy' }))
    const name = screen.getByRole('textbox', { name: 'Topic name' }) as HTMLInputElement
    expect(name.value).toBe('Therapy')
    fireEvent.change(name, { target: { value: 'Mental health' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByRole('rowheader', { name: /^Mental health/ })
    expect(calls.filter(call => call.method === 'PATCH')).toEqual([{ method: 'PATCH', path: '/api/v1/projects/demo/topics/topic-therapy', body: { name: 'Mental health' } }])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename Mental health' })))
  })

  test('deletes a topic after a confirmation that says where its queries go', async () => {
    const calls = installTopicsApi()
    renderQueries()
    await groupedTable()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Therapy' }))
    const confirm = screen.getByRole('group', { name: 'Delete Therapy' })
    expect(within(confirm).getByText('Delete “Therapy”? Its 2 queries move to Unassigned; answers stay.')).toBeTruthy()
    expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete topic' }))

    await waitFor(() => expect(screen.queryByRole('rowheader', { name: /^Therapy/ })).toBeNull())
    expect(calls.filter(call => call.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/api/v1/projects/demo/topics/topic-therapy' }])
    expect(groups().at(-1)).toEqual({ heading: 'Unassigned3 queries', queries: ['Therapy near me', 'Couples therapy', 'Best clinic for kids'] })
    expect(getToasts().find(toast => toast.title === 'Topic deleted')?.detail).toBe('2 queries moved to Unassigned.')
  })

  test('moves a query with its Move menu and keeps focus on that menu', async () => {
    const calls = installTopicsApi()
    renderQueries()
    await groupedTable()

    const menu = screen.getByRole('combobox', { name: 'Move Best clinic for kids to a topic' }) as HTMLSelectElement
    expect(menu.value).toBe('')
    expect([...menu.options].map(option => option.text)).toEqual(['Therapy', 'Urgent care', 'Pediatrics', 'Unassigned'])
    fireEvent.change(menu, { target: { value: 'topic-pediatrics' } })

    await waitFor(() => expect(groups()[2]!.queries).toEqual(['Best clinic for kids']))
    expect(calls.filter(call => call.method === 'PUT')).toEqual([{
      method: 'PUT', path: '/api/v1/projects/demo/topic-assignments', body: { topic: 'topic-pediatrics', queries: ['Best clinic for kids'] },
    }])
    const moved = screen.getByRole('combobox', { name: 'Move Best clinic for kids to a topic' }) as HTMLSelectElement
    expect(moved.value).toBe('topic-pediatrics')
    await waitFor(() => expect(document.activeElement).toBe(moved))
    // The last unassigned query left, so the Unassigned group goes with it.
    expect(groups().map(group => group.heading.split(/\d/)[0])).toEqual(['Therapy', 'Urgent care', 'Pediatrics'])

    fireEvent.change(screen.getByRole('combobox', { name: 'Move Walk-in clinic hours to a topic' }), { target: { value: '' } })
    await waitFor(() => expect(groups().at(-1)?.queries).toEqual(['Walk-in clinic hours']))
    expect(calls.filter(call => call.method === 'PUT').at(-1)?.body).toEqual({ topic: null, queries: ['Walk-in clinic hours'] })
  })

  test('a refused move puts the query back and says why', async () => {
    installTopicsApi({
      refuse: call => call.method === 'PUT'
        ? jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Not tracked by "demo": "Best clinic for kids".' } }, 400)
        : undefined,
    })
    renderQueries()
    await groupedTable()

    fireEvent.change(screen.getByRole('combobox', { name: 'Move Best clinic for kids to a topic' }), { target: { value: 'topic-therapy' } })
    await waitFor(() => expect(getToasts().map(toast => toast.title)).toContain('Could not change the topic'))
    await waitFor(() => expect(groups().at(-1)).toEqual({ heading: 'Unassigned1 query', queries: ['Best clinic for kids'] }))
    expect(getToasts().find(toast => toast.title === 'Could not change the topic')?.detail).toBe('Not tracked by "demo": "Best clinic for kids".')
  })

  test('search finds queries by their topic’s name and hides the groups it does not match', async () => {
    installTopicsApi()
    renderQueries()
    await groupedTable()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tracked queries' }), { target: { value: 'urgent' } })
    expect(groups().map(group => group.queries)).toEqual([['Walk-in clinic hours']])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tracked queries' }), { target: { value: 'nothing like this' } })
    expect(screen.getByText('No tracked queries match that search.')).toBeTruthy()
  })
})
