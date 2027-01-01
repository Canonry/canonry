import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { ApiError } from '../src/api.js'
import { GroupMembershipImportPanel, type GroupMembershipImport } from '../src/components/project/advanced-measurement/GroupMembershipImport.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import {
  PROJECT, clickReady, createFakeService, draftFixture, expectNoInternalWords, group, openStep, property, renderSection, stepButton, tick, type,
} from './advanced-measurement-fixture.js'

afterEach(() => {
  cleanup()
  resetToasts()
})

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const lastToast = () => getToasts().at(-1)?.title

async function readSitemap(): Promise<void> {
  await screen.findByRole('heading', { name: 'Add Properties' })
  type('Sitemap URL', 'https://portfolio.example/sitemap.xml')
  click('Read sitemap')
  await screen.findByRole('heading', { name: 'Which folders are your Properties in?' })
}

test('adds the ticked folders of a sitemap one after the other and includes all of their pages', async () => {
  const hotels = Array.from({ length: 213 }, (_, index) => property(index + 1, 'proposed'))
  const venues = [property(301, 'proposed', 'venues'), property(302, 'proposed', 'venues')]
  const blog = Array.from({ length: 1_000 }, (_, index) => property(index + 1, 'proposed', 'blog'))
  const fake = createFakeService({ folders: { '/blog/{slug}': blog, '/properties/{slug}': hotels, '/venues/{slug}': venues } })
  renderSection(fake, { projectDomain: 'https://portfolio.example/products' })

  expect(await screen.findByLabelText('Sitemap URL')).toHaveProperty('value', 'https://portfolio.example/sitemap.xml')
  click('Read sitemap')
  expect(await screen.findByText('1,215 pages found in 3 folders')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Tick a folder to continue' })).toHaveProperty('disabled', true)
  tick('/blog/', '/venues/')
  // Properties can still be left out after the import, so this does not stop it.
  expect(screen.getByText('A setup measures up to 1,000 Properties, and this is more.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Continue with 1,002 pages' })).toHaveProperty('disabled', false)
  tick('/blog/', '/properties/')
  expect(screen.queryByText(/and this is more/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Continue with 215 pages' })).toBeTruthy()
  type('Skip pages that contain (optional)', 'rooms, archive*')
  click('Continue with up to 215 pages')

  await screen.findByRole('heading', { name: 'Properties' })
  const excludedSlugPatterns = [{ kind: 'contains', value: 'rooms' }, { kind: 'prefix', value: 'archive' }]
  expect(vi.mocked(fake.service.importSitemap).mock.calls).toEqual(['/properties/{slug}', '/venues/{slug}'].map((pathTemplate, index) => [
    PROJECT, `"mpd_${index + 1}"`,
    { sitemapUrl: 'https://portfolio.example/sitemap.xml', rule: { primary: { host: 'portfolio.example', pathTemplate }, excludedSlugPatterns } },
  ]))
  expect(fake.service.applySitemapSelection).toHaveBeenCalledTimes(1)
  expect(fake.service.applySitemapSelection).toHaveBeenCalledWith(PROJECT, '"mpd_3"', [...hotels, ...venues].map(({ discoveryIdentity }) => ({ discoveryIdentity, action: 'create' })))
  expect(lastToast()).toBe('215 pages added.')
  expect((await stepButton('Properties')).textContent).toContain('215, no groups')
})

test('says why a sitemap cannot be read, and reads a changed address again', async () => {
  const folders = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`/folder-${index + 1}/{slug}`, [property(index + 1, 'proposed')]]))
  const fake = createFakeService({ folders })
  renderSection(fake)
  await screen.findByRole('heading', { name: 'Add Properties' })
  const alertAfterReading = async () => {
    click('Read sitemap')
    return (await screen.findByRole('alert')).textContent
  }

  type('Sitemap URL', 'not an address')
  expect(await alertAfterReading()).toBe('Sitemap URL must be a valid web address.')
  expect(fake.service.sitemapFolders).not.toHaveBeenCalled()
  type('Sitemap URL', 'portfolio.example')
  vi.mocked(fake.service.sitemapFolders).mockRejectedValueOnce(new ApiError('Target host timed out', 502)).mockResolvedValueOnce([])
  expect(await alertAfterReading()).toBe('Could not read this sitemap. Check the address and try again.')
  click('Read sitemap')
  expect(await screen.findByText('No pages on your project’s domain were found in this sitemap.')).toBeTruthy()

  click('Read sitemap')
  await screen.findByRole('heading', { name: 'Which folders are your Properties in?' })
  expect(fake.service.sitemapFolders).toHaveBeenLastCalledWith(PROJECT, 'https://portfolio.example/sitemap.xml')
  expect(screen.getAllByRole('checkbox')).toHaveLength(20)
  click('Show all 25 folders')
  expect(screen.getAllByRole('checkbox')).toHaveLength(25)
  type('Sitemap URL', 'portfolio.example/other.xml')
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('keeps the folders before one that fails, and adds the rest on the next try', async () => {
  const fake = createFakeService({ folders: { '/properties/{slug}': [property(1, 'proposed')], '/venues/{slug}': [property(2, 'proposed', 'venues')] } })
  const importSitemap = vi.mocked(fake.service.importSitemap)
  const add = importSitemap.getMockImplementation()!
  importSitemap.mockImplementationOnce(add)
    .mockRejectedValueOnce(new ApiError('The setup would be 5 MB, and holds 4 MB.', 400, 'VALIDATION_ERROR', { displayToOperator: true }))
  renderSection(fake)
  await readSitemap()
  tick('/properties/', '/venues/')
  click('Continue with 2 pages')

  expect((await screen.findByRole('alert')).textContent)
    .toBe('Could not import portfolio.example/venues/. The setup would be 5 MB, and holds 4 MB. The folders before it were added.')
  expect(fake.authoring().targets.map(target => [target.stableKey, target.status])).toEqual([['property-001', 'included']])
  await clickReady('Continue with 2 pages')
  await screen.findByRole('heading', { name: 'Properties' })
  expect(fake.authoring().targets.map(target => [target.stableKey, target.status])).toEqual([['property-001', 'included'], ['property-002', 'included']])
  expect(lastToast()).toBe('1 page added.')
})

test('leaves imported pages for the next step when they could not be included', async () => {
  const fake = createFakeService()
  vi.mocked(fake.service.applySitemapSelection).mockRejectedValueOnce(new ApiError('Internal error', 500))
  renderSection(fake)
  await readSitemap()
  // The only folder is ticked for you.
  click('Continue with 1 page')
  expect((await screen.findByRole('alert')).textContent).toBe('The pages are imported, but they are not in the setup yet. Add them in Properties.')
  await clickReady('Continue with 1 page')
  await screen.findByRole('heading', { name: 'Properties' })
  expect(getToasts().at(-1)).toMatchObject({ title: 'No pages were added.', detail: '1 new page waits for your choice.' })
  click('Add it')
  await waitFor(() => expect(lastToast()).toBe('1 Property included.'))
  expect(fake.authoring().targets.map(target => target.status)).toEqual(['included'])
})

test('imports by a typed pattern when no folder fits, and keeps what was typed until that works', async () => {
  const fake = createFakeService({ folders: { '/places/{slug}/info': [property(1, 'proposed')] } })
  renderSection(fake)
  await screen.findByRole('heading', { name: 'Add Properties' })
  type('Sitemap URL', 'portfolio.example')
  fireEvent.click(screen.getByText('Type a URL pattern instead'))
  expect(screen.getByRole('button', { name: 'Import with this pattern' })).toHaveProperty('disabled', true)
  type('Property URL pattern', '/places/*/info')
  type('Additional URL domain', 'places.example')
  click('Import with this pattern')
  expect((await screen.findByRole('alert')).textContent).toBe('Add both an additional domain and its Property URL pattern.')
  expect(fake.service.importSitemap).not.toHaveBeenCalled()

  type('Additional URL pattern', '/*')
  vi.mocked(fake.service.importSitemap).mockRejectedValueOnce(new ApiError('Target host timed out', 502))
  await clickReady('Import with this pattern')
  expect((await screen.findByRole('alert')).textContent).toBe('Could not import these pages. Check the sitemap and the folder, then try again.')
  await clickReady('Import with this pattern')
  await screen.findByRole('heading', { name: 'Properties' })
  expect(fake.service.importSitemap).toHaveBeenLastCalledWith(PROJECT, '"mpd_1"', {
    sitemapUrl: 'https://portfolio.example/sitemap.xml',
    rule: {
      primary: { host: 'portfolio.example', pathTemplate: '/places/{slug}/info' },
      aliases: [{ host: 'places.example', pathTemplate: '/{slug}' }],
    },
  })
})

test('adds Properties by hand, each measured by its own name and page', async () => {
  const fake = createFakeService()
  renderSection(fake)
  await screen.findByRole('heading', { name: 'Add Properties' })
  click('Add manually')
  const add = (name: string, url: string) => {
    type('Property name', name)
    type('Property page URL', url)
    const submit = screen.getByRole('button', { name: 'Add Property' })
    submit.focus()
    fireEvent.click(submit)
  }
  // The two addresses differ only in letters that an identifier cannot hold.
  const added = [['Tokyo', 'https://portfolio.example/東京'], ['Osaka', 'https://portfolio.example/大阪']] as const
  for (const [name, url] of added) {
    add(name, url)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Property name')))
    expect(screen.getByLabelText('Property name')).toHaveProperty('value', '')
  }
  add('Osaka again', 'https://portfolio.example/大阪/')
  expect((await screen.findByRole('alert')).textContent).toBe('This page is already in the setup. Find it in Properties.')
  expect(screen.getByLabelText('Property name')).toHaveProperty('value', 'Osaka again')

  expect(fake.authoring().targets).toEqual(added.map(([label, url]) => (
    { stableKey: expect.any(String), label, aliases: [label], urlMatchers: [url], source: 'manual', status: 'included' }
  )))
  click('Done')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Import sitemap' }))
  click('Continue with 2 Properties')
  await screen.findByRole('heading', { name: 'Properties' })
})

test('asks which Property a moved page is, also after a reload, and adds the pages that are plainly new', async () => {
  // Three pages with one name in their address, and two of them already measured.
  const original = { ...property(1), label: 'Original Store' }
  const twin = { ...property(1, 'included', 'venues'), stableKey: 'property-twin', label: 'Original Store' }
  const moved = { ...property(1, 'proposed', 'stores'), stableKey: 'property-moved', label: 'Moved Store' }
  const fresh = { ...property(3, 'proposed', 'stores'), label: 'Fresh Store' }
  const undecided = property(4, 'proposed')
  const fake = createFakeService({
    initialDraft: draftFixture({ targets: [original, twin, undecided], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }),
    folders: { '/stores/{slug}': [moved, fresh] },
    importWarnings: [
      { code: 'measurement.discovery.rebind_ambiguous', message: 'This could be Target property-001 at a new URL.', path: ['targets', moved.stableKey, 'rebind', original.stableKey] },
      { code: 'measurement.discovery.proposed_new_target', message: 'This matches no existing Target.', path: ['targets', fresh.stableKey] },
    ],
  })
  const view = renderSection(fake)
  await openStep('Import')
  await readSitemap()
  click('Continue with 2 pages')

  expect(await screen.findByText('New page, maybe Original Store')).toBeTruthy()
  expect(fake.service.applySitemapSelection).toHaveBeenLastCalledWith(PROJECT, '"mpd_8"', [{ discoveryIdentity: fresh.discoveryIdentity, action: 'create' }])
  expect(screen.getByText('2 new pages are not in the setup yet. Some may be Properties you already have, at a new address.')).toBeTruthy()
  expect(getToasts().at(-1)).toMatchObject({ title: '1 page added.', detail: '2 new pages wait for your choice.' })
  expectNoInternalWords()
  view.unmount()

  renderSection(fake)
  const row = (await screen.findByText('New page, maybe Original Store')).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: 'Choose' }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Same Property as Original Store/properties/property-001', 'Same Property as Original Store/venues/property-001', 'Add as a new Property', 'Leave out',
  ])
  fireEvent.click(screen.getAllByRole('menuitem')[1]!)

  await waitFor(() => expect(lastToast()).toBe('Original Store now has the new page.'))
  expect(fake.service.applySitemapSelection).toHaveBeenLastCalledWith(PROJECT, '"mpd_9"', [{ discoveryIdentity: moved.discoveryIdentity, action: 'rebind', targetKey: twin.stableKey }])
  expect(screen.queryByText('Moved Store')).toBeNull()
  expect(fake.authoring().assignments).toHaveLength(3)
})

test('puts ticked Properties in a new or a saved group, and includes one that was left out', async () => {
  const fake = createFakeService({ initialDraft: draftFixture({ targets: [property(1), property(2), property(3), property(4, 'excluded')], baseActiveRevision: 4 }) })
  const saved = () => vi.mocked(fake.service.upsertGroup).mock.lastCall![2]
  renderSection(fake)
  await openStep('Properties')
  tick('Select Property 001', 'Select Property 002')
  click('Add to group')
  type('Group name', 'Harbor')
  type('Competitor domains (optional)', 'rival.example, $$$')
  click('Create and add 2')
  expect((await screen.findByRole('alert')).textContent).toBe('“$$$” is not a valid competitor domain.')
  expect(fake.service.upsertGroup).not.toHaveBeenCalled()
  type('Competitor domains (optional)', 'https://Rival.example/rooms')
  click('Create and add 2')
  await waitFor(() => expect(lastToast()).toBe('2 Properties added to Harbor.'))
  expect(saved()).toEqual({
    stableKey: 'group-harbor', label: 'Harbor', targetKeys: ['property-001', 'property-002'],
    competitors: [{ stableKey: 'competitor-rival.example', label: 'rival.example', domain: 'rival.example', aliases: [] }],
  })
  expect((await stepButton('Properties')).textContent).toContain('3, 1 in no group')

  tick('Select Property 003', 'Select Property 004')
  click('Add to group')
  type('Group name', 'harbor ')
  click('Create and add 2')
  expect((await screen.findByRole('alert')).textContent).toBe('A group named “harbor” already exists. Add to it, or choose a different name.')
  fireEvent.click(within(screen.getByRole('group', { name: 'Groups' })).getByRole('button', { name: /^Harbor/ }))
  await waitFor(() => expect(lastToast()).toBe('2 Properties added to Harbor.'))
  // Without a competitor list the server keeps the saved one.
  expect(saved()).toEqual({ stableKey: 'group-harbor', label: 'Harbor', targetKeys: ['property-001', 'property-002', 'property-003', 'property-004'] })
  expect(fake.authoring().targets.map(target => target.status)).toEqual(['included', 'included', 'included', 'included'])

  // Neither name has a letter that an identifier can hold, and they are two groups all the same.
  for (const [index, name] of ['東京', '大阪'].entries()) {
    tick(`Select Property 00${index + 1}`)
    click('Add to group')
    type('Group name', name)
    click('Create and add 1')
    await waitFor(() => expect(lastToast()).toBe(`1 Property added to ${name}.`))
  }
  expect(fake.authoring().groups.map(({ label, targetKeys }) => [label, targetKeys.length])).toEqual([['Harbor', 4], ['東京', 1], ['大阪', 1]])
})

test('changes a group where its Properties are shown, without undoing what someone else saved', async () => {
  const fake = createFakeService({
    initialDraft: draftFixture({
      targets: [property(1), property(2), property(3, 'excluded')],
      groups: [group('Harbor', ['property-001', 'property-002', 'property-003'], ['rival.example', 'old.example'])],
      baseActiveRevision: 4,
    }),
  })
  renderSection(fake)
  await openStep('Properties')
  click(/^Harbor/)
  expect(screen.getByText('Compared with rival.example and old.example')).toBeTruthy()
  tick('Select Property 001')
  click('Remove from Harbor')
  await waitFor(() => expect(lastToast()).toBe('1 Property removed from Harbor.'))
  expect(screen.queryByText('Property 001', { selector: 'td' })).toBeNull()

  click('Edit group')
  type('Group name', 'Harbor West')
  type('Competitor domains (optional)', 'rival.example, mine.example')
  fake.changeElsewhere(({ groups: [first] }) => { first!.competitors.push({ stableKey: 'competitor-theirs', label: 'Theirs', domain: 'theirs.example', aliases: [] }) })
  click('Save group')
  expect(await screen.findByText('This setup changed in another session. The latest one is loaded, so check it and save again.')).toBeTruthy()
  await clickReady('Save group')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit group' })))
  expect(screen.getByText('Compared with rival.example, theirs.example and mine.example')).toBeTruthy()
  // A member that is left out stays in the group, and stays left out.
  expect(fake.authoring().groups).toEqual([expect.objectContaining({ stableKey: 'group-harbor', label: 'Harbor West', targetKeys: ['property-002', 'property-003'] })])
  expect(fake.authoring().targets.map(target => target.status)).toEqual(['included', 'included', 'excluded'])

  click('Remove group')
  await waitFor(() => expect(lastToast()).toBe('Harbor West removed. Its Properties stay in the setup.'))
  expect(screen.getAllByRole('checkbox', { name: /^Select Property/ })).toHaveLength(3)
})

test('leaves Properties out and takes them back, without deciding the new pages that still wait', async () => {
  const fake = createFakeService({
    initialDraft: draftFixture({
      targets: [property(1), property(2), property(3, 'proposed')], assignedQueryIds: ['q-nearby'], groups: [group('Harbor', ['property-001', 'property-002'])], baseActiveRevision: 4,
    }),
  })
  renderSection(fake)
  tick((await screen.findByRole('checkbox', { name: 'Select Property 001' })).getAttribute('aria-label')!)
  click('Leave out')
  await waitFor(() => expect(lastToast()).toBe('1 Property left out of this setup, its groups and its queries.'))
  expect(fake.service.applySitemapSelection).not.toHaveBeenCalled()
  expect(fake.authoring().targets.map(target => target.status)).toEqual(['excluded', 'included', 'proposed'])
  expect(fake.authoring().groups[0]!.targetKeys).toEqual(['property-002'])

  click('Add it')
  await waitFor(() => expect(lastToast()).toBe('1 Property included.'))
  expect(fake.service.applySitemapSelection).toHaveBeenLastCalledWith(
    PROJECT, '"mpd_8"', [{ discoveryIdentity: property(3).discoveryIdentity, action: 'create' }], ['property-002', 'property-003'],
  )
  click('Include Property 001')
  await waitFor(() => expect(fake.authoring().targets.map(target => target.status)).toEqual(['included', 'included', 'included']))
  expect(fake.service.applySitemapSelection).toHaveBeenLastCalledWith(PROJECT, '"mpd_9"', [], ['property-001', 'property-002', 'property-003'])
})

test('edits the names that count as a mention in the row, and keeps what is typed until it is saved', async () => {
  const target = { ...property(1), label: 'Friendly name', aliases: ['Slug name', 'Old name'], identityAliases: ['Slug name Pro'] }
  const fake = createFakeService({ initialDraft: draftFixture({ targets: [target], assignedQueryIds: ['q-nearby'], baseActiveRevision: 4 }) })
  renderSection(fake)
  expect((await screen.findByText('Slug name, Old name, Slug name Pro')).closest('tr')?.textContent).toContain('/properties/property-001')
  const typed = () => screen.getByLabelText<HTMLTextAreaElement>('Names that count as a mention').value

  click('Edit names for Friendly name')
  expect(document.activeElement).toBe(screen.getByLabelText('Property name'))
  type('Names that count as a mention', 'Slug name\n\n Specific product name ')
  // A search that leaves this Property out does not take the open form away.
  type('Search Properties', 'nowhere')
  expect(typed()).toBe('Slug name\n\n Specific product name ')

  let refuse = () => {}
  vi.mocked(fake.service.upsertTarget).mockImplementationOnce(() => new Promise((_, reject) => {
    refuse = () => reject(new ApiError('Target property-001 is invalid', 400))
  }))
  click('Save names')
  // The answer belongs to the open form, so no other step opens before it.
  expect(await stepButton('Queries')).toHaveProperty('disabled', true)
  refuse()
  expect((await screen.findByRole('alert')).textContent).toBe('Could not save these names.')

  fake.changeElsewhere(({ targets: [first] }) => { first!.aliases.push('Their name') })
  await clickReady('Save names')
  expect(await screen.findByText('This setup changed in another session. The latest one is loaded, so check it and save again.')).toBeTruthy()
  expect(typed()).toBe('Slug name\nTheir name\nSpecific product name')
  await clickReady('Save names')

  // The search still leaves its row out, so there is no button to go back to.
  await waitFor(() => expect(screen.getByText('No Properties match this search.').parentElement).toBe(document.activeElement))
  type('Search Properties', '')
  // The form has buttons of its own, so the bar for a ticked Property waits until it closes.
  const bar = () => screen.queryByRole('region', { name: 'Selected Properties' })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Friendly name' }))
  expect(bar()).toBeTruthy()
  click('Edit names for Friendly name')
  expect(bar()).toBeNull()
  expect(screen.getByRole('checkbox', { name: 'Select Friendly name' })).toHaveProperty('disabled', true)
  click('Cancel')
  expect(bar()).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit names for Friendly name' })))
  expect(fake.service.upsertTarget).toHaveBeenLastCalledWith(PROJECT, '"mpd_8"', { ...target, aliases: ['Slug name', 'Their name', 'Specific product name'] })
  expect(fake.authoring().assignments).toHaveLength(1)
})

test('finds a Property by name, mention name or page, and shows fifty until asked for more', async () => {
  const targets = Array.from({ length: 213 }, (_, index) => property(index + 1))
  targets[99]!.aliases = ['The Lighthouse']
  renderSection(createFakeService({ initialDraft: draftFixture({ targets, groups: [group('Harbor', ['property-120'])], baseActiveRevision: 4 }) }))
  const rows = () => screen.queryAllByRole('checkbox', { name: /^Select Property/ }).map(box => box.getAttribute('aria-label')!.slice('Select '.length))
  await openStep('Properties')

  expect(rows()).toHaveLength(50)
  tick('Select all shown Properties')
  expect(screen.getByText('50 selected')).toBeTruthy()
  click('Show 100 more')
  expect(rows()).toHaveLength(150)
  for (const [search, found] of [['lighthouse', ['Property 100']], ['/property-213', ['Property 213']], ['nowhere', []]] as const) {
    type('Search Properties', search)
    expect(rows()).toEqual(found)
  }
  expect(screen.getByText('No Properties match this search.')).toBeTruthy()
  type('Search Properties', '')
  click(/^No group/)
  expect(screen.getByText('Showing 50 of 212')).toBeTruthy()
  click(/^Harbor/)
  expect(rows()).toEqual(['Property 120'])
})

const emptyCounts = {
  dataRows: 0, matchedRows: 0, ambiguousRows: 0, unmatchedRows: 0, invalidRows: 0, duplicateRows: 0, proposedRows: 0, excludedRows: 0, needsAttention: 0,
  groupsReady: 0, groupsToCreate: 0, groupsToExtend: 0, membershipsReady: 0, addedMemberships: 0, unchangedMemberships: 0,
}
const csvRow = (dataRow: number, name: string, groupName: string) => (
  { dataRow, property: name, group: groupName, url: null, normalizedProperty: name.toLowerCase(), normalizedGroupLabel: groupName.toLowerCase() }
)
const matched = { ...csvRow(1, 'Property 001', 'Dallas'), status: 'matched' as const, targetKey: 'property-001', groupKey: 'group-dallas' }
const unmatched = { status: 'unmatched' as const, reason: 'property-not-found' as const }

test('applies only the matched rows of a CSV, and only to the setup it was reviewed against', async () => {
  const fake = createFakeService({
    initialDraft: draftFixture({ targets: [property(1)], baseActiveRevision: 4 }),
    groupMembershipPreview: {
      sourceChecksum: 'a'.repeat(64),
      previewChecksum: 'b'.repeat(64),
      rows: [matched, { ...csvRow(2, 'Unknown', 'Miami'), ...unmatched }],
      groupChanges: [{
        normalizedGroupLabel: 'dallas', groupKey: 'group-dallas', label: 'Dallas', action: 'create', matchedRows: [1],
        targetKeys: ['property-001'], addedTargetKeys: ['property-001'], unchangedTargetKeys: [],
      }],
      counts: { ...emptyCounts, dataRows: 2, matchedRows: 1, unmatchedRows: 1, needsAttention: 1, groupsReady: 1 },
    },
  })
  const csv = 'property,group\nProperty 001,Dallas\nUnknown,Miami'
  renderSection(fake)
  await openStep('Properties')
  click('Import groups from CSV')
  type('Group membership CSV', csv)
  click('Review CSV')
  expect(await screen.findByText('1 matched · 1 group ready · 1 needs attention')).toBeTruthy()
  expect(screen.getByRole('table', { name: 'Groups and memberships ready to apply' }).textContent).toContain('Dallas')
  expect(fake.service.previewGroupMembership).toHaveBeenCalledWith(PROJECT, { csv })
  expect(screen.getByRole('button', { name: 'Apply 1 matched row' })).toHaveProperty('disabled', true)
  tick('I reviewed the exceptions and understand that 1 row will be skipped.')
  fake.changeElsewhere()
  click('Apply 1 matched row')
  expect(await screen.findByText('The setup changed while this CSV was open. Review the latest CSV before applying it.')).toBeTruthy()

  await clickReady('Review CSV')
  await waitFor(() => expect(screen.queryByText(/while this CSV was open/)).toBeNull())
  await clickReady('Apply 1 matched row')
  expect(await screen.findByText('1 membership added.')).toBeTruthy()
  expect(fake.service.applyGroupMembership).toHaveBeenLastCalledWith(PROJECT, '"mpd_8"', {
    csv, sourceChecksum: 'a'.repeat(64), previewChecksum: 'b'.repeat(64), acceptedRows: [1],
  })
})

function renderCsvPreview(rows: NonNullable<GroupMembershipImport['preview']>['rows'], onApply = vi.fn()) {
  render(
    <GroupMembershipImportPanel
      value={{
        csv: 'property,group',
        preview: {
          draftEtag: '"mpd_7"', sourceChecksum: 'a'.repeat(64), previewChecksum: 'b'.repeat(64), rows, groupChanges: [],
          counts: { ...emptyCounts, dataRows: rows.length, needsAttention: rows.filter(row => row.status !== 'matched').length },
        },
        isReviewing: false, isApplying: false, error: null, notice: null, onCsvChange: vi.fn(), onReview: vi.fn(), onApply,
      }}
    />,
  )
  return within(screen.getByRole('table', { name: 'CSV rows that need attention' }))
}

test('says how to fix a CSV group whose name is shared or taken, without the identifier it clashes with', () => {
  const attention = renderCsvPreview([
    { ...csvRow(1, 'Harbor House', 'Dallas'), status: 'ambiguous', reason: 'group-label-ambiguous', candidateGroupKeys: ['dallas-a', 'dallas-b'] },
    {
      ...csvRow(2, 'North Hall', 'A/B'), status: 'invalid', reason: 'group-key-conflict',
      groupKeyConflict: { proposedGroupKey: 'group-a-b', evidence: [{ source: 'draft-target', stableKey: 'group-a-b' }] },
    },
  ])
  expect(attention.getByText('More than one group matches “Dallas”. Rename duplicate groups, then review the CSV again.')).toBeTruthy()
  expect(attention.getByText('The group name “A/B” conflicts with an existing setup identity. Rename the group, then review the CSV again.')).toBeTruthy()
  expect(document.body.textContent).not.toContain('group-a-b')
})

test('pages CSV exceptions, and lets rows be skipped only after the last page', () => {
  const onApply = vi.fn()
  const attention = renderCsvPreview([
    matched,
    ...Array.from({ length: 52 }, (_, index) => ({ ...csvRow(index + 2, `Unknown ${index + 1}`, 'Dallas'), ...unmatched })),
  ], onApply)
  const acknowledgement = screen.getByRole('checkbox', { name: 'I reviewed the exceptions and understand that 52 rows will be skipped.' })
  expect(acknowledgement).toHaveProperty('disabled', true)
  expect(attention.getByText('Unknown 50')).toBeTruthy()
  expect(attention.queryByText('Unknown 51')).toBeNull()
  click('Review next 50 exceptions')
  expect(attention.getByText('Unknown 52')).toBeTruthy()
  fireEvent.click(acknowledgement)
  click('Apply 1 matched row')
  expect(onApply).toHaveBeenCalledWith([1])
})
