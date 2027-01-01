import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { EngineSitemapDto, EngineSitemapsDto } from '@canonry/canonry-contracts'
import { ActionMenu } from '../src/components/shared/ActionMenu.js'
import { SitemapsCard, type SitemapsCardProps } from '../src/components/project/SitemapsCard.js'
import { sitemapPathLabel } from '../src/components/project/GscSection.js'
import { pinClockIn2026 } from './date-display.js'
import { choose } from './menu.js'

afterEach(cleanup)

test('a sitemap reads by its path on the property, and by host elsewhere', () => {
  expect(sitemapPathLabel('https://example.com/sitemap.xml', 'sc-domain:example.com')).toBe('/sitemap.xml')
  // A domain property can hold sitemaps on other hosts; the host must stay visible.
  expect(sitemapPathLabel('https://blog.example.com/sitemap.xml', 'sc-domain:example.com')).toBe('blog.example.com/sitemap.xml')
  expect(sitemapPathLabel('https://example.com/news/sitemap.xml?page=2', 'https://example.com/')).toBe('/news/sitemap.xml?page=2')
  expect(sitemapPathLabel('https://example.com/news/sitemap.xml', 'https://example.com/news')).toBe('/sitemap.xml')
  expect(sitemapPathLabel('http://example.com/sitemap.xml', 'https://example.com/')).toBe('example.com/sitemap.xml')
  expect(sitemapPathLabel('not a url', null)).toBe('not a url')
})

const listed = (url: string, extra: Partial<EngineSitemapDto> = {}): EngineSitemapDto => ({
  url, parentUrl: null, isIndex: false, type: 'sitemap', state: 'ok', statusLabel: 'Success', warnings: 0, errors: 0, urlCount: 3,
  submittedAt: '2026-10-18T09:00:00.000Z', lastReadAt: null, ...extra,
})

test('the list shows one status, the dates and the default tag, sorts by any column, and has no actions for a reader', () => {
  pinClockIn2026()
  renderCard({ readOnly: true, defaultUrl: 'https://example.com/sitemap.xml', data: { ...coverage(), missing: [], sitemaps: [
    listed('https://example.com/news.xml', { urlCount: 900, submittedAt: '2026-11-02T09:00:00.000Z' }),
    listed('https://example.com/sitemap.xml', { state: 'errors', statusLabel: 'Errors', errors: 1 }),
  ] } })
  const rows = () => screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))
  expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Sitemap', 'Status', 'URLs', 'Submitted', 'Last read'])
  expect(rows()).toEqual([
    ['/news.xml', 'Success', '900', 'Nov 2', 'Not yet'],
    ['/sitemap.xmlDefault', 'Errors1 error', '3', 'Oct 18', 'Not yet'],
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Submitted' }))
  expect(rows().map(([path]) => path)).toEqual(['/news.xml', '/sitemap.xmlDefault'])
  fireEvent.click(screen.getByRole('button', { name: 'Submitted' }))
  expect(rows().map(([path]) => path)).toEqual(['/sitemap.xmlDefault', '/news.xml'])
  expect(choose('All statuses', 'Errors')).toEqual(['All statuses', 'Success', 'Errors'])
  expect(rows()).toHaveLength(1)
})

test('the resubmit menu runs the chosen action, and Escape closes it back to its button', () => {
  const index = vi.fn()
  const files = vi.fn()
  render(
    <ActionMenu
      label="Resubmit all"
      menuLabel="Resubmit sitemaps"
      items={[
        { key: 'index', label: 'Resubmit sitemap index', description: 'The index only.', onSelect: index },
        { key: 'files', label: 'Resubmit all files', onSelect: files, disabled: true },
      ]}
    />,
  )
  const trigger = screen.getByRole('button', { name: 'Resubmit all' })
  fireEvent.click(trigger)
  expect(screen.getByRole('menu', { name: 'Resubmit sitemaps' })).not.toBeNull()
  expect((screen.getByRole('menuitem', { name: /^Resubmit all files/ }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: /^Resubmit sitemap index/ }))
  expect(index).toHaveBeenCalledOnce()
  expect(files).not.toHaveBeenCalled()
  expect(screen.queryByRole('menu')).toBeNull()
})

const coverage = (): EngineSitemapsDto => ({
  syncedAt: '2026-11-04T06:00:00.000Z',
  sitemaps: [],
  missing: [{ url: 'https://example.com/pages.xml', foundIn: ['site'] }],
})

function renderCard(props: Partial<SitemapsCardProps>) {
  render(
    <SitemapsCard
      engine="Google"
      data={coverage()}
      label={(url) => url.replace('https://example.com', '')}
      canSubmit
      onSubmit={async (urls) => urls}
      submitting={false}
      notRead={<p>Never read</p>}
      {...props}
    />,
  )
}

test('a missing sitemap reads Sent only when the engine accepted it', async () => {
  const refused = vi.fn(async () => [] as string[])
  renderCard({ onSubmit: refused })
  fireEvent.click(screen.getByRole('button', { name: 'Add to Google' }))
  await waitFor(() => expect(refused).toHaveBeenCalledWith(['https://example.com/pages.xml']))
  // The engine refused, so the row stays missing and can be tried again.
  const rejected = within(screen.getByRole('table'))
  expect(rejected.getByText('Missing')).not.toBeNull()
  expect(rejected.queryByText('Sent')).toBeNull()
  expect((screen.getByRole('button', { name: 'Add to Google' }) as HTMLButtonElement).disabled).toBe(false)
  cleanup()

  renderCard({})
  fireEvent.click(screen.getByRole('button', { name: 'Add to Google' }))
  const accepted = within(screen.getByRole('table'))
  expect(await accepted.findByRole('button', { name: 'Sent' })).toBeTruthy()
  expect(accepted.queryByText('Missing')).toBeNull()
})

test('Add another keeps the URL box open when the engine refuses the sitemap', async () => {
  let accept = false
  renderCard({ onSubmit: async (urls) => (accept ? urls : []) })
  fireEvent.click(screen.getByRole('button', { name: 'Add another' }))
  fireEvent.change(screen.getByLabelText('Sitemap URL'), { target: { value: 'https://example.com/extra.xml' } })
  fireEvent.click(screen.getByRole('button', { name: 'Submit to Google' }))
  await waitFor(() => expect((screen.getByLabelText('Sitemap URL') as HTMLInputElement).value).toBe('https://example.com/extra.xml'))
  await Promise.resolve()
  expect(screen.queryByLabelText('Sitemap URL')).not.toBeNull()

  accept = true
  fireEvent.click(screen.getByRole('button', { name: 'Submit to Google' }))
  await waitFor(() => expect(screen.queryByLabelText('Sitemap URL')).toBeNull())
})
