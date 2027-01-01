import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { MeasurementDraftCompileCheck, MeasurementPlanResponse } from '@canonry/canonry-contracts'

import { ApiError } from '../src/api.js'
import { assignmentPreviewErrorMessage, setupErrorMessage } from '../src/components/project/advanced-measurement/service.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import {
  PROJECT, checksumOf, clickReady, createFakeService, draftFixture, expectNoInternalWords, group, openStep, property, renderSection, stepButton,
} from './advanced-measurement-fixture.js'

afterEach(() => {
  cleanup()
  resetToasts()
})

const publishButton = () => screen.getByRole('button', { name: 'Publish setup' })
/** One Property with one query, on top of published revision 4. */
const readyDraft = () => draftFixture({ targets: [property(1)], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 })

test('keeps internal setup terminology out of customer-facing errors', () => {
  expect(setupErrorMessage(new ApiError('Measurement draft Target was not found', 404), 'Could not save this Property.'))
    .toBe('Could not save this Property.')
  expect(setupErrorMessage(new Error('Target Stores needs a competitor domain'), 'Could not save this group.'))
    .toBe('Target Stores needs a competitor domain')
  expect(assignmentPreviewErrorMessage(new ApiError(
    'Group "Dallas" has no Properties to assign.',
    400,
    'VALIDATION_ERROR',
    { displayToOperator: true },
  )))
    .toBe('Group "Dallas" has no Properties to assign.')
  expect(assignmentPreviewErrorMessage(new ApiError('Invalid "preview-assignments" payload', 400, 'VALIDATION_ERROR')))
    .toBe('Could not check what this adds.')
  const missingEngine = { ruleId: 'execution-context-no-provider', severity: 'fail', path: ['assignments', 0, 'providers'], message: 'Choose a provider.' }
  const preview = (severity: string) => new ApiError('Review the assignments.', 400, 'VALIDATION_ERROR', {
    displayToOperator: true, currentChecks: [], candidateChecks: [{ ...missingEngine, severity }],
  })
  expect(assignmentPreviewErrorMessage(preview('fail'))).toEqual({ needsEngine: true })
  expect(assignmentPreviewErrorMessage(preview('warn'))).toBe('Review the assignments.')
})

test('starts a draft from the published revision and keeps the later steps closed until it has a Property', async () => {
  const fake = createFakeService({ activeRevision: 4 })
  renderSection(fake)

  await screen.findByRole('heading', { name: 'Add Properties' })
  expect(fake.service.createDraft).toHaveBeenCalledTimes(1)
  expect(fake.service.createDraft).toHaveBeenCalledWith(PROJECT, 4)
  for (const step of ['Properties', 'Queries', 'Review'] as const) expect(await stepButton(step)).toHaveProperty('disabled', true)
})

test('fixes a shared name where the check reports it, then publishes exactly the version the next check covered', async () => {
  const targets = [property(1), property(2)].map(target => ({ ...target, aliases: [target.label, 'The Harbor'], identityAliases: [`The Harbor ${target.label}`] }))
  const onPublished = vi.fn()
  const fake = createFakeService({
    initialDraft: draftFixture({ targets, assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }),
    checks: ({ targets: [, second] }) => second!.aliases.includes('The Harbor') ? [{
      ruleId: 'target-alias-ambiguous', severity: 'fail', path: ['targets', 1, 'aliases', 1],
      message: 'Target alias "The Harbor" is also claimed by Target property-001.',
    }] : [],
  })
  renderSection(fake, { onPublished })
  expect(await screen.findByText('The Harbor is also used by Property 001')).toBeTruthy()

  await openStep('Review')
  expect(screen.getByText('One thing to fix before you can publish.')).toBeTruthy()
  expect(screen.getByText('“The Harbor” counts as a mention for two Properties')).toBeTruthy()
  expect((await stepButton('Properties')).textContent).toContain('1 to fix')
  expect(publishButton()).toHaveProperty('disabled', true)
  expectNoInternalWords()

  fireEvent.click(screen.getByRole('button', { name: 'Edit names' }))
  const form = within(screen.getByRole('form', { name: 'Names for Property 001 and Property 002' }))
  for (const [name, names] of [['Property 001', 'Property 001\nHarbor East'], ['Property 002', 'Property 002\nHarbor West']] as const) {
    fireEvent.change(within(form.getByRole('group', { name })).getByLabelText('Names that count as a mention'), { target: { value: names } })
  }
  const check = vi.mocked(fake.service.diffPreview)
  const answer = check.getMockImplementation()!
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  check.mockImplementationOnce(async project => { await held; return answer(project) })
  fireEvent.click(form.getByRole('button', { name: 'Save names' }))

  expect(await screen.findByText('Checking your setup…')).toBeTruthy()
  expect(vi.mocked(fake.service.upsertTarget).mock.calls).toEqual([
    [PROJECT, '"mpd_7"', { ...targets[0], aliases: ['Property 001', 'Harbor East'] }],
    [PROJECT, '"mpd_8"', { ...targets[1], aliases: ['Property 002', 'Harbor West'] }],
  ])
  expect(publishButton()).toHaveProperty('disabled', true)
  release()
  expect(await screen.findByText('Ready to publish.')).toBeTruthy()
  expect(screen.getByText('1 provider request: 1 query on 1 answer engine')).toBeTruthy()
  expect(screen.getByText('2 Property changes, 2 query assignment changes')).toBeTruthy()

  fireEvent.click(publishButton())
  await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1))
  expect(fake.service.publish).toHaveBeenCalledTimes(1)
  expect(fake.service.publish).toHaveBeenCalledWith(PROJECT, '"mpd_9"', { expectedActiveRevision: 4, expectedCompiledChecksum: checksumOf(9) })
})

test('leaves a name without the brand uncounted until someone counts it, in the list or on Review', async () => {
  const named = (index: number, label: string, aliases: string[] = []) => ({ ...property(index), label, aliases })
  const spa = named(3, 'Northstar Spa', ['Northstar Spa'])
  const fake = createFakeService({
    initialDraft: draftFixture({ targets: [named(1, 'Botox'), named(2, 'Fillers'), spa, named(4, 'Peels'), { ...named(5, 'Lasers'), status: 'excluded' }], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }),
    checks: ({ targets }) => targets.flatMap((target, index) => target.status === 'included' && target.aliases.length === 0
      ? [{ ruleId: 'target-name-unconfirmed', severity: 'warn', path: ['targets', index, 'aliases'], message: '' }] : []),
  })
  const names = () => fake.authoring().targets.map(target => target.aliases)
  renderSection(fake, { brandNames: ['Northstar'] })
  expect(await screen.findByText('3 names do not include your brand, so they do not count as mentions yet. An answer about another business can use a name like “Botox” too.')).toBeTruthy()
  expect(screen.getByText('“Fillers” does not include your brand').closest('td')?.textContent).toContain('No names yet')
  fireEvent.click(screen.getByRole('button', { name: /^No names/ }))
  expect(screen.getAllByRole('checkbox', { name: /^Select (?!all)/ })).toHaveLength(3)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Peels' }))
  fireEvent.click(screen.getByRole('button', { name: 'Count as mentions' }))
  await waitFor(() => expect(getToasts().at(-1)?.title).toBe('1 name now counts as a mention.'))
  expect(names()).toEqual([[], [], ['Northstar Spa'], ['Peels'], []])
  expect(screen.getByRole('table', { name: 'Properties' }).parentElement).toBe(document.activeElement)

  await openStep('Review')
  expect(await screen.findByText('You can publish, but look at one thing first.')).toBeTruthy()
  expect(screen.getByText('An answer about another business can use the same name. Count the names that only mean you. Until then, Mentioned leaves these 2 Properties out. Affected: Botox and Fillers.')).toBeTruthy()
  // The step has no tick, and nothing stops publishing.
  expect((await stepButton('Properties')).textContent).toBe('2Properties4, no groups')
  expect(publishButton()).toHaveProperty('disabled', false)
  expect(screen.getByRole('button', { name: 'Edit names' })).toBeTruthy()
  expectNoInternalWords()
  fireEvent.click(screen.getByRole('button', { name: 'Count all 2 as mentions' }))
  expect(await screen.findByText('Ready to publish.')).toBeTruthy()
  expect(getToasts().at(-1)?.title).toBe('2 names now count as mentions.')
  expect(screen.getByRole('list', { name: 'Setup' })).toBe(document.activeElement)
  expect((await stepButton('Properties')).textContent).toBe('Properties4, no groupsDone')
  expect(names()).toEqual([['Botox'], ['Fillers'], ['Northstar Spa'], ['Peels'], []])
})

test('publishes after a refused try, once the setup is checked under the settings that changed', async () => {
  const onPublished = vi.fn()
  const fake = createFakeService({ initialDraft: readyDraft() })
  renderSection(fake, { onPublished })
  await openStep('Review')
  await screen.findByText('Ready to publish.')
  fake.changeSettings()
  fireEvent.click(publishButton())
  expect((await screen.findByRole('alert')).textContent).toBe('The setup changed before it could be published. Review the latest draft and publish again.')
  expect(onPublished).not.toHaveBeenCalled()

  await clickReady('Publish setup')
  await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1))
  expect(fake.service.publish).toHaveBeenLastCalledWith(PROJECT, '"mpd_7"', { expectedActiveRevision: 4, expectedCompiledChecksum: checksumOf(7, 1) })
})

test('goes back to the step that has work left when someone else leaves every Property out', async () => {
  const fake = createFakeService({ initialDraft: readyDraft() })
  renderSection(fake)
  await openStep('Review')
  await screen.findByText('Ready to publish.')
  fake.changeElsewhere(authoring => {
    authoring.targets[0]!.status = 'excluded'
    authoring.assignments = []
  })
  fireEvent.click(publishButton())
  expect(await screen.findByRole('heading', { name: 'Properties' })).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Review the latest draft and publish again.')
  expect(await stepButton('Review')).toHaveProperty('disabled', true)
})

test('keeps publishing closed while a sweep still uses the published setup', async () => {
  const view = renderSection(createFakeService({ initialDraft: readyDraft() }), { sweepActive: true })
  await openStep('Review')
  await screen.findByText('Ready to publish.')

  expect(publishButton()).toHaveProperty('disabled', true)
  expect(screen.getByText('A check is queued or running. Publish after it finishes.').getAttribute('role')).toBe('status')
  view.update({ sweepActive: false })
  expect(publishButton()).toHaveProperty('disabled', false)
})

test('ticks no step without an answer from the check, and keeps the problems it knows while a later check fails', async () => {
  let isOwned = false
  const fake = createFakeService({
    initialDraft: readyDraft(),
    checks: () => isOwned ? [] : [{ ruleId: 'target-url-matcher-unowned', severity: 'fail', path: ['targets', 0, 'urlMatchers', 0], message: '' }],
  })
  const stopped = new ApiError('Target compiler stopped.', 500)
  const check = vi.mocked(fake.service.diffPreview).mockRejectedValueOnce(stopped)
  const view = renderSection(fake, { projectRevision: 1 })
  await openStep('Review')
  const checkFailed = async (properties: string) => {
    expect((await screen.findByRole('alert')).textContent).toContain('Could not check this setup.')
    expect((await stepButton('Properties')).textContent).toBe(properties)
    expect(publishButton()).toHaveProperty('disabled', true)
    expectNoInternalWords()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
  }

  await checkFailed('2Properties1, no groups')
  expect(await screen.findByText('One thing to fix before you can publish.')).toBeTruthy()
  // The problem names project settings as a way out, so a change there is checked without a click.
  isOwned = true
  check.mockRejectedValueOnce(stopped)
  view.update({ projectRevision: 2 })
  await checkFailed('!Properties1 to fix')
  expect(await screen.findByText('Ready to publish.')).toBeTruthy()
  expect((await stepButton('Properties')).textContent).toBe('Properties1, no groupsDone')
  expect(publishButton()).toHaveProperty('disabled', false)
})

test('counts a Property’s new name at once when it includes the brand, and says so before it is saved', async () => {
  const waiting = { ...property(1), label: 'Botox', aliases: [] as string[] }
  const fake = createFakeService({ initialDraft: draftFixture({ targets: [waiting, property(2)], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }) })
  renderSection(fake, { brandNames: ['Northstar'] })
  fireEvent.click(await screen.findByRole('button', { name: 'Edit names for Botox' }))
  const form = within(screen.getByRole('form', { name: 'Names for Botox' }))
  const type = (value: string) => fireEvent.change(form.getByRole('textbox', { name: 'Property name' }), { target: { value } })
  type('Botox Rooms')
  expect(form.queryByText(/will count as a mention/)).toBeNull()
  type('Northstar Botox')
  expect(form.getByText('“Northstar Botox” will count as a mention.')).toBeTruthy()
  // A name typed in by hand is the one that counts instead.
  const names = form.getByRole('textbox', { name: 'Names that count as a mention' })
  fireEvent.change(names, { target: { value: 'Northstar Skin Rooms' } })
  expect(form.queryByText(/will count as a mention/)).toBeNull()
  fireEvent.change(names, { target: { value: '' } })
  fireEvent.click(form.getByRole('button', { name: 'Save names' }))
  await waitFor(() => expect(fake.authoring().targets[0]).toMatchObject({ label: 'Northstar Botox', aliases: ['Northstar Botox'] }))
})

test('shows ten problems at a time, and edits names in place only for a few Properties', async () => {
  const shared = Array.from({ length: 12 }, (_, index) => `Shared name ${index + 1}`)
  const targets = [1, 2, 3, 4].map(index => ({ ...property(index), aliases: index < 3 ? shared : [] }))
  const checks: MeasurementDraftCompileCheck[] = [
    ...shared.map((_, index) => ({ ruleId: 'target-alias-ambiguous', severity: 'fail' as const, message: '', path: ['targets', 1, 'aliases', index] })),
    ...targets.map((_, index) => ({ ruleId: 'target-without-aliases', severity: 'warn' as const, message: '', path: ['targets', index, 'aliases'] })),
  ]
  renderSection(createFakeService({ initialDraft: draftFixture({ targets, assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }), checks: () => checks }))
  await openStep('Review')

  expect(await screen.findAllByRole('button', { name: 'Edit names' })).toHaveLength(10)
  expect(screen.queryByText('Add names that count as a mention')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 13 problems' }))
  expect(screen.getAllByRole('button', { name: 'Edit names' })).toHaveLength(12)
  expect(screen.getByText('Add names that count as a mention')).toBeTruthy()
})

test('loads the latest draft and checks that one when someone else publishes during the check', async () => {
  const fake = createFakeService({ initialDraft: readyDraft() })
  const check = vi.mocked(fake.service.diffPreview)
  const answer = check.getMockImplementation()!
  check.mockImplementationOnce(project => { fake.publishElsewhere({ rebase: true }); return answer(project) })
  renderSection(fake)

  expect(await screen.findByText('The published setup changed while this one was being checked. The latest draft is loaded; review it again.')).toBeTruthy()
  await openStep('Review')
  await clickReady('Publish setup')
  await waitFor(() => expect(fake.service.publish).toHaveBeenCalledTimes(1))
  expect(fake.service.publish).toHaveBeenCalledWith(PROJECT, '"mpd_8"', { expectedActiveRevision: 5, expectedCompiledChecksum: checksumOf(8) })
})

test('asks for a restart when a newer setup was published first, and restarts from that one', async () => {
  const fake = createFakeService({ initialDraft: readyDraft() })
  renderSection(fake)
  await openStep('Review')
  await screen.findByText('Ready to publish.')
  fake.publishElsewhere()
  fireEvent.click(publishButton())

  expect(await screen.findByText('This draft is based on an older published setup.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Publish setup' })).toBeNull()
  expect(fake.service.discard).not.toHaveBeenCalled()
  await clickReady('Discard draft and restart')
  expect(await screen.findByRole('heading', { name: 'Add Properties' })).toBeTruthy()
  expect(fake.service.discard).toHaveBeenCalledWith(PROJECT, '"mpd_7"')
  expect(fake.service.createDraft).toHaveBeenCalledWith(PROJECT, 5)
})

test.each(['here', 'in another session'])('discards the draft once that is confirmed, when it is still open %s', async where => {
  const fake = createFakeService({ initialDraft: readyDraft() })
  renderSection(fake)
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
  expect(fake.service.discard).not.toHaveBeenCalled()

  if (where !== 'here') fake.discardElsewhere()
  fireEvent.click(screen.getByRole('button', { name: 'Discard unpublished changes' }))
  expect(await screen.findByText('Start setup from the project Overview.')).toBeTruthy()
  expect(fake.service.discard).toHaveBeenCalledWith(PROJECT, '"mpd_7"')
  expect(document.body.textContent).not.toContain('Measurement plan draft')
})

test('lets a viewer read every step of the draft without a control that changes it', async () => {
  const fake = createFakeService({
    initialDraft: draftFixture({
      targets: [property(1), property(2, 'proposed'), property(3, 'excluded')],
      groups: [group('Harbor', ['property-001'], ['rival.example'])],
      assignedQueryIds: ['q-nearby'],
      baseActiveRevision: 4,
    }),
  })
  renderSection(fake, { canEdit: false, onCreateQueries: vi.fn(), onManageProjectQueries: vi.fn() })

  for (const [step, heading, content] of [
    ['Import', 'Imported pages', '3 pages from portfolio.example/properties/.'],
    ['Properties', 'Properties', 'Compared with rival.example'],
    ['Queries', 'Queries', 'event venues nearby'],
    ['Review', 'Review', '1 Property in 1 group: Harbor 1. 1 new page not in the setup yet.'],
  ] as const) {
    await openStep(step)
    if (step === 'Properties') fireEvent.click(screen.getByRole('button', { name: /^Harbor/ }))
    const section = screen.getByRole('heading', { name: heading }).closest('section')!
    expect(section.textContent).toContain('Viewer access')
    expect(section.textContent).toContain(content)
    for (const role of ['checkbox', 'textbox', 'combobox']) expect(within(section).queryByRole(role)).toBeNull()
    // The buttons that are left filter a list or explain a word.
    const others = within(section).queryAllByRole('button').filter(button => !button.closest('[role=group][aria-label^="Show "]'))
    expect(others.map(button => button.getAttribute('aria-label'))).toEqual(step === 'Review' ? ['An assignment is one query checked for one Property.'] : [])
  }
  expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
  for (const [name, method] of Object.entries(fake.service)) if (!name.startsWith('load')) expect(method, name).not.toHaveBeenCalled()
})

/** The setup that is live as revision 4. */
function livePlan(compiledChecksum: string): MeasurementPlanResponse['active'] {
  return {
    revision: 4,
    checksum: compiledChecksum,
    createdAt: '2026-08-02T12:00:00.000Z',
    plan: {
      schemaVersion: 2,
      identities: { projectBrand: { canonicalHost: 'portfolio.example', ownedHosts: ['portfolio.example'], names: ['Example Portfolio'] } },
      targets: [{
        stableKey: 'property-001', label: 'Harbor House', aliases: ['The Harbor'], mentionNotApplicable: false, discoveryIdentity: null,
        urlMatchers: [
          { kind: 'exact', url: 'https://portfolio.example/venues/harbor-house', pathCase: 'insensitive' },
          { kind: 'prefix', host: 'portfolio.example', pathPrefix: '/harbor-house', pathCase: 'insensitive' },
          { kind: 'host', host: 'harbor-house.example' },
        ],
      }],
      groups: [group('Harbor', ['property-001'], ['rival.example'])],
      querySnapshots: [], assignments: [{ targetKey: 'property-001', queryId: 'q-nearby', queryClass: 'non-brand', executionNodeKey: 'execution-1' }],
      executionNodes: [], usageEdges: [], compiledChecksum,
    },
  }
}

test('has nothing to publish while the draft is the setup that is live', async () => {
  const fake = createFakeService({ initialDraft: readyDraft() })
  const check = vi.mocked(fake.service.diffPreview)
  const answer = check.getMockImplementation()!
  check.mockImplementation(async project => {
    const found = await answer(project)
    return found.ok ? { ...found, diff: { ...found.diff, targets: found.diff.groups, assignments: { added: 0, removed: 0, reclassified: 0 } } } : found
  })
  const view = renderSection(fake, { publishedPlan: livePlan(checksumOf(7)) })
  await openStep('Review')
  expect(await screen.findByText('This is the setup that is published now.')).toBeTruthy()
  expect(screen.getByText('Nothing to publish')).toBeTruthy()
  expect(publishButton()).toHaveProperty('disabled', true)

  view.update({ publishedPlan: livePlan(checksumOf(6)) })
  expect(await screen.findByText('Changes to markets or answer engines only.')).toBeTruthy()
  expect(publishButton()).toHaveProperty('disabled', false)
})

test('shows a viewer the published setup when nobody has a draft open', async () => {
  const fake = createFakeService({ activeRevision: 4 })
  renderSection(fake, {
    canEdit: false,
    publishedPlan: livePlan(checksumOf(4)),
  })

  expect(await screen.findByText('Harbor House')).toBeTruthy()
  for (const page of ['https://portfolio.example/venues/harbor-house', 'https://portfolio.example/harbor-house/*', 'harbor-house.example']) {
    expect(screen.getByText(page)).toBeTruthy()
  }
  await openStep('Queries')
  expect(screen.getByText('event venues nearby').closest('tr')?.textContent).toContain('Harbor')
  expect(screen.queryByText('Draft')).toBeNull()
  expect(fake.service.createDraft).not.toHaveBeenCalled()
})
