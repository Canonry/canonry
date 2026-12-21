import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ProjectSettingsSection, type ProjectSettingsProject } from '../src/components/project/ProjectSettingsSection.js'
import { updateProject, type ProjectSettingsPatch } from '../src/api.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

function project(overrides: Partial<ProjectSettingsProject> = {}): ProjectSettingsProject {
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

function renderSettings(
  proj: ProjectSettingsProject,
  onUpdateProject: (projectName: string, updates: ProjectSettingsPatch) => Promise<void> = vi.fn().mockResolvedValue(undefined),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const view = render(
    <QueryClientProvider client={client}>
      <ProjectSettingsSection project={proj} onUpdateProject={onUpdateProject} />
    </QueryClientProvider>,
  )
  return {
    ...view,
    rerenderProject: (next: ProjectSettingsProject, nextSave = onUpdateProject) => {
      view.rerender(
        <QueryClientProvider client={client}>
          <ProjectSettingsSection project={next} onUpdateProject={nextSave} />
        </QueryClientProvider>,
      )
    },
  }
}

/** Each closed SettingRow trigger as `[label, summary]` pairs, in order. */
function settingsRows(): Array<[string, string]> {
  return [...document.querySelectorAll('#project-details [id^="p-"] > button')].map(button => [
    button.children[0]?.textContent ?? '',
    button.children[1]?.textContent ?? '',
  ])
}

function rowTrigger(id: string): HTMLButtonElement {
  return document.querySelector(`#${id} > button`) as HTMLButtonElement
}

test.each([
  { country: 'US', language: 'en', market: 'United States · English' },
  { country: 'gb', language: 'FR', market: 'United Kingdom · French' },
])('settings name the $country / $language market as people read it, and Website by its plain name', ({ country, language, market }) => {
  renderSettings(project({ country, language }))
  expect(settingsRows().map(([label]) => label)).toEqual([
    'Name',
    'Website',
    'Other sites you own',
    'Other names',
    'Market',
    'Places',
    'Download answers',
    'Delete project',
  ])
  expect(settingsRows().find(([label]) => label === 'Market')?.[1]).toBe(market)
  expect(settingsRows().find(([label]) => label === 'Website')?.[1]).toBe('acme.example')
  expect(screen.queryByText('Canonical domain')).toBeNull()
  expect(screen.queryByText('Search Locations')).toBeNull()
})

test('each expandable row names its fields, and Website still saves the canonical domain', async () => {
  const onUpdateProject = vi.fn().mockResolvedValue(undefined)
  renderSettings(project(), onUpdateProject)

  fireEvent.click(rowTrigger('p-name'))
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Acme')

  fireEvent.click(rowTrigger('p-market'))
  expect((screen.getByLabelText('Country') as HTMLSelectElement).value).toBe('US')
  expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('en')

  fireEvent.click(rowTrigger('p-owned'))
  expect((screen.getByLabelText('Sites or pages') as HTMLTextAreaElement).placeholder).toBe('docs.example.com')

  fireEvent.click(rowTrigger('p-alias'))
  expect((screen.getByLabelText('Names') as HTMLTextAreaElement).value).toBe('Acme Co')

  fireEvent.click(rowTrigger('p-site'))
  const website = screen.getByLabelText('Website') as HTMLInputElement
  expect(website.value).toBe('acme.example')

  fireEvent.change(website, { target: { value: 'www.acme.example' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onUpdateProject).toHaveBeenCalledWith('acme', {
    expectedConfigRevision: 4,
    canonicalDomain: 'www.acme.example',
  }))
})

test('settings show saved paths, reject invalid paths, and save or clear the whole list', async () => {
  const save = vi.fn().mockResolvedValue(undefined)
  const saved = project({ ownedUrlPrefixes: ['github.com/Acme/store'] })
  const { rerenderProject } = renderSettings(saved, save)
  expect(settingsRows()).toContainEqual(['Other sites you own', 'docs.acme.example, github.com/Acme/store'])

  const openOwned = () => fireEvent.click(rowTrigger('p-owned'))
  const change = (value: string) => fireEvent.change(screen.getByLabelText('Sites or pages'), { target: { value } })
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  openOwned()
  expect((screen.getByLabelText('Sites or pages') as HTMLTextAreaElement).value).toBe('docs.acme.example\ngithub.com/Acme/store')
  change('docs.acme.example\ngithub.com/Acme/store?query=bad')
  submit()
  const invalidField = screen.getByLabelText('Sites or pages')
  expect(document.activeElement).toBe(invalidField)
  expect(invalidField.getAttribute('aria-invalid')).toBe('true')
  const error = screen.getByRole('alert')
  expect(error.textContent).toContain('Use a public host and path')
  expect(save).not.toHaveBeenCalled()

  const ownedUrlPrefixes = ['github.com/Acme/store', 'npmjs.com/package/@acme/store']
  change('docs.acme.example\nhttps://github.com/Acme/store/\n\nwww.npmjs.com/package/@acme/store')
  expect(screen.queryByRole('alert')).toBeNull()
  submit()
  await waitFor(() => expect(document.activeElement).toBe(rowTrigger('p-owned')))
  expect(save).toHaveBeenCalledWith('acme', { expectedConfigRevision: 4, ownedUrlPrefixes })

  rerenderProject({ ...saved, ownedUrlPrefixes, configRevision: 5 })
  openOwned()
  change('')
  submit()
  await waitFor(() => expect(save).toHaveBeenLastCalledWith('acme', {
    expectedConfigRevision: 5,
    ownedDomains: [],
    ownedUrlPrefixes: [],
  }))
})

test('a refresh during editing keeps the original revision and a conflict leaves the draft intact', async () => {
  const current = project({ configRevision: 5, aliases: ['Acme Group'], ownedUrlPrefixes: ['github.com/Acme/store'] })
  const draft = 'docs.acme.example\nnpmjs.com/package/@acme/store'
  const requests: unknown[] = []
  const message = 'The project changed since it was loaded. Reload it before saving.'
  onTestFinished(mockFetch((url, init) => {
    requests.push([init?.method, pathOf(url), JSON.parse(String(init?.body))])
    return requests.length === 1
      ? jsonResponse({ error: { code: 'PROJECT_REVISION_CONFLICT', message, details: { expected: 4, actual: 5 } } }, 409)
      : jsonResponse({ ...current, configRevision: 6, ownedUrlPrefixes: [...(current.ownedUrlPrefixes ?? []), 'npmjs.com/package/@acme/store'] })
  }))
  async function save(name: string, patch: ProjectSettingsPatch) { await updateProject(name, patch) }
  const { rerenderProject } = renderSettings(project(), save)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const field = () => screen.getByLabelText('Sites or pages') as HTMLTextAreaElement

  fireEvent.click(rowTrigger('p-owned'))
  fireEvent.change(field(), { target: { value: draft } })
  rerenderProject(current)
  click('Save')
  expect((await screen.findByRole('alert')).textContent).toContain(message)
  expect(field().value).toBe(draft)
  expect(requests).toEqual([['PATCH', '/api/v1/projects/acme', {
    expectedConfigRevision: 4,
    ownedUrlPrefixes: ['npmjs.com/package/@acme/store'],
  }]])

  click('Cancel')
  fireEvent.click(rowTrigger('p-owned'))
  expect(field().value).toBe('docs.acme.example\ngithub.com/Acme/store')
  fireEvent.change(field(), { target: { value: `${field().value}\nnpmjs.com/package/@acme/store` } })
  click('Save')
  await waitFor(() => expect(rowTrigger('p-owned').getAttribute('aria-expanded')).toBe('false'))
  expect(requests.slice(1)).toEqual([['PATCH', '/api/v1/projects/acme', {
    expectedConfigRevision: 5,
    ownedUrlPrefixes: ['github.com/Acme/store', 'npmjs.com/package/@acme/store'],
  }]])
})
