import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ProjectSettingsSection } from '../src/components/project/ProjectSettingsSection.js'
import { updateProject, type ProjectSettingsPatch } from '../src/api.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

function project(overrides: { country?: string; language?: string } = {}) {
  return {
    name: 'acme',
    configRevision: 4,
    displayName: 'Acme',
    canonicalDomain: 'acme.example',
    ownedDomains: ['docs.acme.example'],
    aliases: ['Acme Co'],
    country: 'US',
    language: 'en',
    locations: [],
    defaultLocation: null,
    ...overrides,
  }
}

/** The read-only settings table as label/value pairs, in order. */
function settingsRows(): Array<[string, string]> {
  return [...document.querySelectorAll('section table > tbody > tr')].map(row => [
    row.children[0]?.textContent ?? '',
    row.children[1]?.textContent ?? '',
  ])
}

test.each([
  { country: 'US', language: 'en', market: 'United States · English' },
  { country: 'gb', language: 'FR', market: 'United Kingdom · French' },
])('settings name the $country / $language market as people read it, and the main domain by its plain name', ({ country, language, market }) => {
  render(<ProjectSettingsSection project={project({ country, language })} onUpdateProject={vi.fn()} />)
  expect(settingsRows().map(([label]) => label)).toEqual(['Display name', 'Main domain', 'Owned domains', 'Owned URL prefixes', 'Aliases', 'Market', 'Search locations'])
  expect(settingsRows().find(([label]) => label === 'Market')?.[1]).toBe(market)
  expect(settingsRows().find(([label]) => label === 'Main domain')?.[1]).toBe('acme.example')
  expect(screen.queryByText('Canonical domain')).toBeNull()
  expect(screen.queryByText('Search Locations')).toBeNull()
})

test('the editor names every field, and Main domain still saves the canonical domain', async () => {
  const onUpdateProject = vi.fn().mockResolvedValue(undefined)
  render(<ProjectSettingsSection project={project()} onUpdateProject={onUpdateProject} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }))

  expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Acme')
  expect((screen.getByLabelText('Country') as HTMLInputElement).value).toBe('US')
  expect((screen.getByLabelText('Language') as HTMLInputElement).value).toBe('en')
  expect((screen.getByLabelText('Owned domains') as HTMLInputElement).placeholder).toBe('docs.example.com')
  expect((screen.getByLabelText('Aliases') as HTMLInputElement).placeholder).toBe('Facebook')
  const mainDomain = screen.getByLabelText('Main domain') as HTMLInputElement
  expect(mainDomain.value).toBe('acme.example')

  fireEvent.change(mainDomain, { target: { value: 'www.acme.example' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('acme', {
    expectedConfigRevision: 4,
    canonicalDomain: 'www.acme.example',
  }))
})

test('settings show saved paths, reject a host alone, and save or clear the whole list', async () => {
  const save = vi.fn().mockResolvedValue(undefined)
  const saved = { ...project(), ownedUrlPrefixes: ['github.com/Acme/store'] }
  const { rerender } = render(<ProjectSettingsSection project={saved} onUpdateProject={save} />)
  expect(settingsRows()).toContainEqual(['Owned URL prefixes', 'github.com/Acme/store'])
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }))
  const change = (value: string) => fireEvent.change(screen.getByLabelText('Owned URL prefixes'), { target: { value } })
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  edit()
  expect((screen.getByLabelText('Owned URL prefixes') as HTMLTextAreaElement).value).toBe('github.com/Acme/store')
  change('github.com')
  submit()
  const invalidField = screen.getByLabelText('Owned URL prefixes')
  expect(document.activeElement).toBe(invalidField)
  expect(invalidField.getAttribute('aria-invalid')).toBe('true')
  const error = screen.getByRole('alert')
  expect(error.textContent).toContain('Use a public host and path')
  expect(invalidField.getAttribute('aria-describedby')?.split(' ')).toContain(error.id)
  expect(save).not.toHaveBeenCalled()

  const ownedUrlPrefixes = ['github.com/Acme/store', 'npmjs.com/package/@acme/store']
  change('https://github.com/Acme/store/\n\nwww.npmjs.com/package/@acme/store')
  expect(screen.queryByRole('alert')).toBeNull()
  submit()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit settings' })))
  expect(save).toHaveBeenCalledWith('acme', { expectedConfigRevision: 4, ownedUrlPrefixes })

  rerender(<ProjectSettingsSection project={{ ...saved, ownedUrlPrefixes, configRevision: 5 }} onUpdateProject={save} />)
  edit()
  change('')
  submit()
  await waitFor(() => expect(save).toHaveBeenLastCalledWith('acme', { expectedConfigRevision: 5, ownedUrlPrefixes: [] }))
})

test('a refresh during editing keeps the original revision and a conflict leaves the draft intact', async () => {
  const current = { ...project(), configRevision: 5, aliases: ['Acme Group'], ownedUrlPrefixes: ['github.com/Acme/store'] }
  const draft = 'npmjs.com/package/@acme/store'
  const requests: unknown[] = []
  const message = 'The project changed since it was loaded. Reload it before saving.'
  onTestFinished(mockFetch((url, init) => {
    requests.push([init?.method, pathOf(url), JSON.parse(String(init?.body))])
    return requests.length === 1
      ? jsonResponse({ error: { code: 'PROJECT_REVISION_CONFLICT', message, details: { expected: 4, actual: 5 } } }, 409)
      : jsonResponse({ ...current, configRevision: 6, ownedUrlPrefixes: [...current.ownedUrlPrefixes, draft] })
  }))
  async function save(name: string, patch: ProjectSettingsPatch) { await updateProject(name, patch) }
  const { rerender } = render(<ProjectSettingsSection project={project()} onUpdateProject={save} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const field = () => screen.getByLabelText('Owned URL prefixes') as HTMLTextAreaElement
  click('Edit settings')
  fireEvent.change(field(), { target: { value: draft } })
  rerender(<ProjectSettingsSection project={current} onUpdateProject={save} />)
  click('Save changes')
  expect((await screen.findByRole('alert')).textContent).toContain(message)
  expect(field().value).toBe(draft)
  expect(requests).toEqual([['PATCH', '/api/v1/projects/acme', { expectedConfigRevision: 4, ownedUrlPrefixes: [draft] }]])

  click('Cancel')
  click('Edit settings')
  expect(field().value).toBe('github.com/Acme/store')
  fireEvent.change(field(), { target: { value: field().value + '\n' + draft } })
  click('Save changes')
  await screen.findByRole('button', { name: 'Edit settings' })
  expect(requests.slice(1)).toEqual([['PATCH', '/api/v1/projects/acme', {
    expectedConfigRevision: 5, ownedUrlPrefixes: ['github.com/Acme/store', draft],
  }]])
})
