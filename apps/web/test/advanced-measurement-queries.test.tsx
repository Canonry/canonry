import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'

import { ApiError } from '../src/api.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import {
  PROJECT, QUERIES, choose, clickReady, createFakeService, draftFixture, expectNoInternalWords, group, openStep, property, renderSection, settle, stepButton, tick, type, type StepName,
} from './advanced-measurement-fixture.js'

afterEach(() => {
  cleanup()
  resetToasts()
  window.sessionStorage.clear()
})

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const pick = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }))
const lastToast = () => getToasts().at(-1)?.title
const bar = () => screen.queryByRole('region', { name: 'Selected queries' })
const checkedFor = (query: string) => screen.getByText(query, { selector: 'td' }).closest('tr')!.querySelector('[data-label="Checked for"]')!.textContent
/** Three Properties on top of published revision 4, none of them with a query. */
const threeProperties = () => draftFixture({ targets: [property(1), property(2), property(3)], baseActiveRevision: 4 })
/** The project saves queries under ids of its own, and answers with its whole list. */
const createdQueries = () => vi.fn(async (texts: readonly string[]) => [...QUERIES, ...texts.map((query, index) => ({ id: `created-${index + 1}`, query }))])

test('assigns the ticked queries to the Properties that were chosen and checked', async () => {
  const fake = createFakeService({ initialDraft: threeProperties() })
  renderSection(fake)
  await openStep('Queries')
  expect(bar()).toBeNull()
  expect(screen.getByRole('button', { name: 'Assign a query to continue' })).toHaveProperty('disabled', true)

  tick('Select event venues nearby')
  expect(screen.getByText('Choose which Properties to check for.')).toBeTruthy()
  choose('Check for', 'Specific Properties…')
  expect(screen.getByText('Tick at least one Property.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Assign' })).toHaveProperty('disabled', true)
  await settle(() => tick('Property 003', 'Property 001'))
  expect(screen.getByText('Adds 2 requests to each run, 2 in total')).toBeTruthy()
  click('Assign')
  await waitFor(() => expect(bar()).toBeNull())
  const first = { targetKeys: ['property-001', 'property-003'], queryIds: ['q-nearby'] }
  expect(vi.mocked(fake.service.previewAssignments).mock.calls).toEqual([[PROJECT, first]])
  expect(vi.mocked(fake.service.applyAssignments).mock.calls).toEqual([[PROJECT, '"mpd_7"', first]])
  expect(lastToast()).toBe('1 query assigned to 2 Properties.')
  expect(checkedFor('event venues nearby')).toBe('Property 001 and Property 003')
  expect(screen.getByText('Property 002 has no queries yet.')).toBeTruthy()

  await settle(() => { tick('Select all shown queries'); choose('Check for', 'Every Property (3)') })
  expect(screen.getByText('Adds 4 requests to each run, 6 in total')).toBeTruthy()
  click('Assign')
  await waitFor(() => expect(lastToast()).toBe('2 queries assigned to every Property.'))
  expect(checkedFor('private event spaces')).toBe('Every Property')
  await settle(() => tick('Select event venues nearby'))
  expect(screen.getByText('Already assigned, 6 requests in each run')).toBeTruthy()
  expect(screen.queryByText(/no queries yet/)).toBeNull()
  expectNoInternalWords()
})

test('uses the engines the setup already has, unless one is chosen for these assignments', async () => {
  const route = 'openrouter:google/gemini-2.5-pro'
  const initialDraft = draftFixture({
    targets: [property(1), property(2), property(3)], assignedQueryIds: ['q-nearby'], groups: [group('Dallas', ['property-001', 'property-003'])], baseActiveRevision: 4,
  })
  // Only the published setup still knows this model.
  initialDraft.authoring.assignments[0]!.executionContexts = [{ providers: ['openai'], models: { openai: 'gpt-market-b' }, location: null, executionNodeKey: 'execution-1' }]
  const fake = createFakeService({ initialDraft })
  renderSection(fake, { engineReady: false, executionProviders: [route] })
  await openStep('Queries')

  for (const [engine, contextOverride] of [
    ['Default engines', undefined],
    ['OpenAI · GPT Market B', { providers: ['openai'], models: { openai: 'gpt-market-b' } }],
    ['Gemini 2.5 Pro via OpenRouter', { providers: [route], models: {} }],
  ] as const) {
    await settle(() => { tick('Select private event spaces'); choose('Check for', 'Dallas (2)'); choose('Answer engine', engine) })
    click('Assign')
    await waitFor(() => expect(bar()).toBeNull())
    const input = { groupKeys: ['group-dallas'], queryIds: ['q-private'], ...(contextOverride ? { contextOverride } : {}) }
    expect(fake.service.previewAssignments).toHaveBeenLastCalledWith(PROJECT, input)
    expect(fake.service.applyAssignments).toHaveBeenLastCalledWith(PROJECT, expect.any(String), input)
  }
  expect(lastToast()).toBe('1 query assigned to Dallas.')
})

test('keeps what was ticked while the project waits for an engine', async () => {
  const initialDraft = { ...threeProperties() }
  initialDraft.authoring.defaultContext = { providers: [], locations: [] }
  initialDraft.authoring.groups = [group('Dallas', ['property-001', 'property-002'])]
  const fake = createFakeService({ initialDraft })
  const setup = await fake.service.loadSetup(PROJECT)
  vi.mocked(fake.service.loadSetup).mockResolvedValueOnce({ ...setup, answerVisibilityProviderReady: false })
  const waiting = renderSection(fake, { engineSettingsLink: <a href="/settings">Connect an engine</a>, onCreateQueries: createdQueries() })
  expect(await screen.findByRole('link', { name: 'Connect an engine' })).toHaveProperty('pathname', '/settings')
  await openStep('Queries')
  await settle(() => { tick('Select all shown queries'); choose('Check for', 'Dallas (2)') })
  expect(screen.getByText('Connect an engine to assign queries.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Assign' })).toHaveProperty('disabled', true)
  expect(fake.service.previewAssignments).not.toHaveBeenCalled()
  click('Add queries')
  expect(screen.queryByText('Write one query for every Property')).toBeNull()
  waiting.unmount()

  renderSection(fake)
  expect(await screen.findByText('Adds 4 requests to each run, 4 in total')).toBeTruthy()
  expect(screen.getByText('2 selected')).toBeTruthy()
  expect(fake.service.previewAssignments).toHaveBeenCalledWith(PROJECT, { groupKeys: ['group-dallas'], queryIds: ['q-nearby', 'q-private'] })
  expect(fake.service.applyAssignments).not.toHaveBeenCalled()
})

test('changes what one query is checked for in its own row, and only unassigns one the project dropped', async () => {
  const fake = createFakeService({
    initialDraft: draftFixture({ targets: [property(1), property(2)], assignedQueryIds: ['q-nearby', 'q-dropped'], baseActiveRevision: 4 }),
  })
  renderSection(fake, { executionProviders: ['openai'], executionProviderModels: { openai: 'gpt-5-search' } })
  await openStep('Queries')
  click('Change Unavailable tracked query')
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Unassign'])
  pick('Unassign')
  await waitFor(() => expect(lastToast()).toBe('Query unassigned.'))
  // The row is gone, and its button with it.
  expect(document.activeElement).toBe(screen.getByRole('table', { name: 'Queries' }).parentElement)
  expect(fake.service.removeAssignment).toHaveBeenCalledWith(PROJECT, '"mpd_7"', ['property-001', 'property-002'], 'q-dropped')
  expect(screen.queryByText('Unavailable tracked query')).toBeNull()

  click('Change event venues nearby')
  pick('Change Properties')
  const form = within(screen.getByRole('form', { name: 'Properties for event venues nearby' }))
  tick('Property 001', 'Property 002')
  expect(form.getByRole('button', { name: 'Tick a Property' })).toHaveProperty('disabled', true)
  tick('Property 002')
  choose('Answer engine', 'OpenAI · GPT-5 Search')
  vi.mocked(fake.service.replaceAssignments).mockRejectedValueOnce(new ApiError('Target property-002 is invalid', 400))
  click('Check for 1 Property')
  expect((await form.findByRole('alert')).textContent).toBe('Could not change the Properties of this query.')
  // Someone else adds a Property and checks the same query for it.
  fake.changeElsewhere(authoring => {
    authoring.targets.push(property(3))
    authoring.assignments.push({ ...authoring.assignments[0]!, targetKey: 'property-003' })
  })
  await clickReady('Check for 1 Property')
  await clickReady('Check for 2 Properties')

  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change event venues nearby' })))
  expect(lastToast()).toBe('Query assigned to 2 Properties.')
  expect(fake.service.replaceAssignments).toHaveBeenLastCalledWith(PROJECT, '"mpd_9"', {
    targetKeys: ['property-002', 'property-003'], queryIds: ['q-nearby'], contextOverride: { providers: ['openai'], models: { openai: 'gpt-5-search' } },
  })
  expect(checkedFor('event venues nearby')).toBe('Property 002 and Property 003')

  // In the list of open queries the row goes with the change, and its button with it.
  click(/^Not assigned/)
  click('Change private event spaces')
  pick('Choose Properties')
  tick('Property 001')
  await clickReady('Check for 1 Property')
  await waitFor(() => expect(screen.getByText('Every query is assigned.').parentElement).toBe(document.activeElement))
})

test('checks an assignment again after it could not be checked, and after someone else changed the setup', async () => {
  const fake = createFakeService({ initialDraft: draftFixture({ targets: [property(1), property(2)], baseActiveRevision: 4 }) })
  const preview = vi.mocked(fake.service.previewAssignments)
  const answer = preview.getMockImplementation()!
  preview.mockRejectedValueOnce(new ApiError('Internal error', 500))
    // This answer is about a newer setup than the one on the screen.
    .mockImplementationOnce((...input) => { fake.changeElsewhere(); return answer(...input) })
  renderSection(fake)
  await openStep('Queries')
  tick('Select event venues nearby')
  choose('Check for', 'Every Property (2)')
  for (const reason of ['Could not check what this adds.', 'The setup changed while this was being checked.']) {
    expect((await within(bar()!).findByText(reason, { exact: false })).textContent).toBe(`${reason} Try again`)
    expect(screen.getByRole('button', { name: 'Assign' })).toHaveProperty('disabled', true)
    click('Try again')
  }
  expect(await screen.findByText('Adds 2 requests to each run, 2 in total')).toBeTruthy()

  fake.changeElsewhere(authoring => { authoring.targets.push(property(3)) })
  click('Assign')
  expect((await screen.findByRole('alert')).textContent).toBe('This setup changed in another session. The latest draft is loaded; review your changes again.')
  expect(await screen.findByText('Adds 3 requests to each run, 3 in total')).toBeTruthy()
  click('Assign')
  await waitFor(() => expect(lastToast()).toBe('1 query assigned to every Property.'))
  expect(vi.mocked(fake.service.applyAssignments).mock.calls).toEqual([
    [PROJECT, '"mpd_8"', { targetKeys: ['property-001', 'property-002'], queryIds: ['q-nearby'] }],
    [PROJECT, '"mpd_9"', { targetKeys: ['property-001', 'property-002', 'property-003'], queryIds: ['q-nearby'] }],
  ])
})

test('adds the first queries of a project without leaving the setup', async () => {
  const onManageProjectQueries = vi.fn()
  const onCreateQueries = createdQueries().mockRejectedValueOnce(new ApiError('This project already has 100 queries, its limit.', 400))
  const view = renderSection(createFakeService({ initialDraft: threeProperties() }), { queries: [], onCreateQueries, onManageProjectQueries })
  await openStep('Queries')
  click('Manage project queries')
  expect(onManageProjectQueries).toHaveBeenCalledTimes(1)
  type('New queries', ' event venues nearby \n\nprivate event spaces\nevent venues nearby')
  click('Add 2 queries')
  // The project says which query it refused and why, so its own words are shown.
  expect((await screen.findByRole('alert')).textContent).toBe('This project already has 100 queries, its limit.')
  expect(screen.getByLabelText('New queries')).toHaveProperty('value', ' event venues nearby \n\nprivate event spaces\nevent venues nearby')
  await clickReady('Add 2 queries')
  await waitFor(() => expect(lastToast()).toBe('2 queries added. Tick them to choose which Properties to check for.'))
  expect(onCreateQueries).toHaveBeenLastCalledWith(['event venues nearby', 'private event spaces'])
  expect(screen.getByLabelText('New queries')).toHaveProperty('value', '')

  view.update({ queries: QUERIES })
  tick('Select event venues nearby')
  view.update({ queries: QUERIES.slice(1) })
  await waitFor(() => expect(lastToast()).toBe('Some selected queries are no longer saved.'))
  expect(bar()).toBeNull()
})

test('writes one query for each Property and checks it for that Property alone', async () => {
  const route = 'openrouter:anthropic/claude-3.7-sonnet'
  const fake = createFakeService({ initialDraft: threeProperties() })
  const onCreateQueries = createdQueries()
  const { applyPairedAssignments, loadDraft } = fake.service
  const apply = vi.mocked(applyPairedAssignments).getMockImplementation()!
  let release = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.mocked(applyPairedAssignments).mockRejectedValueOnce(new ApiError('Internal error', 500)).mockImplementationOnce(async (...input) => { await gate; return apply(...input) })
  renderSection(fake, { onCreateQueries, executionProviders: [route] })
  await openStep('Queries')
  click('Add queries')
  fireEvent.click(screen.getByText('Write one query for every Property'))
  const written = () => within(screen.getByRole('list', { name: 'Queries this pattern writes' })).getAllByRole('listitem').map(item => item.textContent)
  const addPattern = (name: string) => within(screen.getByLabelText('Query pattern').closest('form')!).getByRole('button', { name })

  type('Query pattern', 'events nearby')
  expect(screen.getByText('Add {property} to the pattern, or add it above as a single query.')).toBeTruthy()
  expect(addPattern('Add queries')).toHaveProperty('disabled', true)
  type('Query pattern', 'events at {property}')
  expect(written()).toEqual(['events at Property 001', 'events at Property 002', 'events at Property 003'])
  choose('Properties to write for', 'Specific Properties…')
  tick('Property 003', 'Property 001')
  choose('Answer engine for these queries', 'Claude 3.7 Sonnet via OpenRouter')
  expect(written()).toEqual(['events at Property 001', 'events at Property 003'])
  fireEvent.click(addPattern('Add 2 queries'))
  expect((await screen.findByRole('alert')).textContent).toBe('The queries were added to the project, but not assigned to their Properties. Try again to assign them.')
  expect(screen.getByLabelText('Query pattern')).toHaveProperty('value', 'events at {property}')

  const readsBefore = vi.mocked(loadDraft).mock.calls.length
  fireEvent.click(addPattern('Add 2 queries'))
  await waitFor(() => expect(applyPairedAssignments).toHaveBeenCalledTimes(2))
  expect(addPattern('Adding…')).toHaveProperty('disabled', true)
  release()
  await waitFor(() => expect(lastToast()).toBe('2 queries added, each checked for its own Property.'))
  expect(loadDraft).toHaveBeenCalledTimes(readsBefore + 1)
  expect(onCreateQueries).toHaveBeenLastCalledWith(['events at Property 001', 'events at Property 003'])
  const pairs = [{ targetKey: 'property-001', queryId: 'created-1' }, { targetKey: 'property-003', queryId: 'created-2' }]
  expect(applyPairedAssignments).toHaveBeenLastCalledWith(PROJECT, '"mpd_7"', pairs, { providers: [route], models: {} })
  expect(fake.authoring().assignments).toEqual(pairs.map(pair => expect.objectContaining(pair)))
  expect(screen.getByLabelText('Query pattern')).toHaveProperty('value', '')
})

const inTexas = (city: string) => ({ label: city, city, region: 'TX', country: 'US' })
/** Two Properties with a published run each, and two markets that share the first one's. */
function marketsDraft() {
  const initialDraft = draftFixture({
    targets: [property(1), property(2)], assignedQueryIds: ['q-nearby'], groups: [group('Texas', ['property-001', 'property-002'])], baseActiveRevision: 4,
  })
  const [first, second] = initialDraft.authoring.assignments
  first!.executionContexts = ['Dallas', 'Austin'].map(city => ({
    providers: ['openai'], models: { openai: 'gpt-test' }, location: inTexas(city), executionNodeKey: `execution-${city.toLowerCase()}`,
  }))
  second!.executionContexts = [{ providers: ['openai'], models: { openai: 'gpt-test' }, location: inTexas('Waco'), executionNodeKey: 'execution-waco' }]
  const run = (city: string, targetKey = 'property-001') => ({ executionNodeKey: `execution-${city}`, targetKey, queryId: 'q-nearby' })
  initialDraft.authoring.reportingScopes = [
    { stableKey: 'market-dallas', label: 'Dallas', kind: 'market', groupKey: 'group-texas', usageEdges: [run('dallas')] },
    { stableKey: 'market-statewide', label: 'Statewide', kind: 'market', groupKey: 'group-texas', usageEdges: [run('dallas'), run('waco', 'property-002')] },
  ]
  return { initialDraft, run }
}

test('makes and changes a market from exactly the ticked runs of a Property', async () => {
  const { initialDraft, run } = marketsDraft()
  const fake = createFakeService({ initialDraft })
  const saved = () => vi.mocked(fake.service.upsertMarket).mock.lastCall![2]
  renderSection(fake)
  await openStep('Queries')
  fireEvent.click(screen.getByText('Markets (2)'))
  click('Add market')
  type('Market name', 'dallas')
  const austin = () => screen.getByRole('checkbox', { name: /Property 001.*Austin.*Non-brand/ })
  fireEvent.click(austin())
  expect(screen.getByRole('checkbox', { name: /Property 001.*Dallas.*Non-brand/ })).toHaveProperty('checked', false)
  // The list follows the typing. Enter there would save a market that is not finished.
  expect(fireEvent.keyDown(screen.getByLabelText('Find assignments'), { key: 'Enter' })).toBe(false)
  click('Save market')
  expect((await screen.findByRole('alert')).textContent).toBe('A market with this name already exists. Edit it, or choose another name.')
  type('Market name', 'Austin')
  click('Save market')
  expect(await screen.findByText('Markets (3)')).toBeTruthy()
  expect(saved()).toEqual({ stableKey: 'market-austin', label: 'Austin', kind: 'market', usageEdges: [run('austin')] })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add market' }))

  await clickReady('Edit Dallas market')
  type('Market name', 'Dallas customers')
  fireEvent.click(austin())
  fake.changeElsewhere(({ reportingScopes: [first] = [] }) => { first!.usageEdges.push(run('waco', 'property-002')) })
  click('Save market')
  expect(await screen.findByText('3 assignments selected')).toBeTruthy()
  await clickReady('Save market')
  await waitFor(() => expect(saved()).toEqual({
    stableKey: 'market-dallas', label: 'Dallas customers', kind: 'market', groupKey: 'group-texas', usageEdges: [run('dallas'), run('austin'), run('waco', 'property-002')],
  }))
})

test('does not save a market without a run that is gone from the setup', async () => {
  const { initialDraft } = marketsDraft()
  const fake = createFakeService({ initialDraft })
  renderSection(fake)
  await openStep('Queries')
  fireEvent.click(screen.getByText('Markets (2)'))
  click('Edit Statewide market')
  type('Market name', 'All of Texas')
  fake.changeElsewhere(({ assignments: [, second] }) => { second!.executionContexts = [] })
  click('Save market')
  await screen.findByText('This setup changed in another session. The latest one is loaded, so check it and save again.')
  await clickReady('Save market')
  expect(await screen.findByText('A selected assignment changed. Cancel, open the market again and check its assignments.')).toBeTruthy()
  expect(fake.authoring().reportingScopes!.map(({ label, usageEdges }) => [label, usageEdges.length])).toEqual([['Dallas', 1], ['Statewide', 2]])
})

test('asks before another step takes away what is typed, whichever form it is in', async () => {
  const fake = createFakeService(marketsDraft())
  renderSection(fake, { onCreateQueries: createdQueries() })
  const addPanel = () => screen.getByRole('button', { name: 'Add queries', expanded: true })
  const forms: [name: string, step: StepName, next: StepName, fill: () => void][] = [
    ['names', 'Properties', 'Queries', () => { click('Edit names for Property 001'); type('Property name', 'Harbor House') }],
    ['new Property', 'Properties', 'Import', () => { click('Add Property'); type('Property name', 'Harbor House') }],
    ['group', 'Properties', 'Review', () => { click(/^Texas/); click('Edit group'); type('Competitor domains (optional)', 'rival.example') }],
    ['Properties of a query', 'Queries', 'Import', () => { click('Change event venues nearby'); pick('Change Properties'); tick('Property 001') }],
    ['market', 'Queries', 'Review', () => { fireEvent.click(screen.getByText('Markets (2)')); click('Edit Dallas market'); type('Market name', 'Dallas customers') }],
    ['new queries', 'Queries', 'Properties', () => { click('Add queries'); type('New queries', 'harbor hotels'); fireEvent.click(addPanel()) }],
  ]
  for (const [name, step, next, fill] of forms) {
    await openStep(step)
    fill()
    fireEvent.click(await stepButton(next))
    const question = within(screen.getByRole('dialog', { name: 'Discard what you typed?' }))
    if (name !== 'new queries') fireEvent.click(question.getByRole('button', { name: 'Discard it' }))
    else fireEvent.click(question.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await stepButton(name === 'new queries' ? step : next)).getAttribute('aria-current'), name).toBe('step')
  }
  // The closed panel still holds them.
  click('Add queries')
  expect(screen.getByLabelText('New queries')).toHaveProperty('value', 'harbor hotels')
  type('New queries', '')
  await openStep('Import')
  for (const [method, call] of Object.entries(fake.service)) if (!/^(?:load|diffPreview)/.test(method)) expect(call, method).not.toHaveBeenCalled()
})

test('moves one market to another engine, and leaves a market that shares a run with it alone', async () => {
  const route = 'openrouter:google/gemini-2.5-pro'
  const { initialDraft } = marketsDraft()
  const fake = createFakeService({ initialDraft })
  vi.mocked(fake.service.previewMarketRouting).mockRejectedValueOnce(new ApiError('Internal error', 500))
  renderSection(fake, { executionProviders: [route] })
  await openStep('Queries')
  fireEvent.click(screen.getByText('Markets (2)'))
  expect(screen.getByRole('button', { name: 'Move market' })).toHaveProperty('disabled', true)
  await settle(() => { choose('Market', /^Dallas/); choose('Answer engine', 'Gemini 2.5 Pro via OpenRouter') })
  expect(screen.getByRole('alert').textContent).toBe('Could not check what this changes.')
  click('Try again')
  expect(await screen.findByText('1 of 1 assignment will change. Adds 1 request to each run, 3 in total.')).toBeTruthy()
  click('Move market')
  await waitFor(() => expect(lastToast()).toBe('Dallas moved.'))
  const input = { marketKeys: ['market-dallas'], contextOverride: { providers: [route], models: {} } }
  expect(fake.service.previewMarketRouting).toHaveBeenLastCalledWith(PROJECT, input)
  expect(fake.service.routeMarkets).toHaveBeenCalledWith(PROJECT, '"mpd_7"', input)
})

test('asks again which Properties to check for once the chosen group is gone', async () => {
  const initialDraft = threeProperties()
  initialDraft.authoring.groups = [group('Dallas', ['property-001'])]
  renderSection(createFakeService({ initialDraft }))
  await openStep('Queries')
  await settle(() => { tick('Select event venues nearby'); choose('Check for', 'Dallas (1)') })
  click('Back')
  await screen.findByRole('heading', { name: 'Properties' })
  click(/^Dallas/)
  click('Remove group')
  await waitFor(() => expect(lastToast()).toBe('Dallas removed. Its Properties stay in the setup.'))
  await openStep('Queries')
  expect(screen.getByText('Choose which Properties to check for.')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Check for' })).toHaveProperty('value', '')
})

test('keeps long lists short, and ticks only the queries it shows', async () => {
  const queries = Array.from({ length: 55 }, (_, index) => ({ id: `q-${index + 1}`, query: `Service query ${index + 1}`, createdAt: QUERIES[0]!.createdAt }))
  const targets = Array.from({ length: 55 }, (_, index) => property(index + 1))
  renderSection(createFakeService({ initialDraft: draftFixture({ targets, assignedQueryIds: ['q-55'], baseActiveRevision: 4 }) }), { queries })
  await openStep('Queries')
  tick('Select all shown queries')
  expect(screen.getByText('50 selected')).toBeTruthy()
  choose('Check for', 'Specific Properties…')
  const picker = within(screen.getByRole('group', { name: 'Properties to check for' }))
  expect(picker.getAllByRole('checkbox')).toHaveLength(50)
  type('Find a Property', '055')
  await settle(() => tick('Property 055'))
  expect(picker.getByText('1 of 55 Properties ticked')).toBeTruthy()
  type('Search queries', 'query 55')
  expect(screen.getAllByRole('checkbox', { name: /^Select Service query/ })).toHaveLength(1)
  type('Search queries', '')
  click('Clear selection')
  click(/^Not assigned/)
  click('Show all 54 queries')
  expect(screen.getAllByRole('checkbox', { name: /^Select Service query/ })).toHaveLength(54)
})

test('waits for the project’s queries, and says when they cannot be loaded', async () => {
  const onRetryQueries = vi.fn()
  const fake = createFakeService({ initialDraft: draftFixture({ targets: [property(1)], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }) })
  const view = renderSection(fake, { queries: [], isQueryLoading: true, onRetryQueries })
  await openStep('Queries')
  expect(screen.getByText('Loading the project’s queries…')).toBeTruthy()
  view.update({ isQueryLoading: false, isQueryError: true })
  expect(screen.getByRole('alert').textContent).toContain('Could not load the project’s queries.')
  click('Try again')
  expect(onRetryQueries).toHaveBeenCalledTimes(1)
  view.update({ isQueryLoading: false, queries: QUERIES })
  expect(checkedFor('event venues nearby')).toBe('Property 001')
})
