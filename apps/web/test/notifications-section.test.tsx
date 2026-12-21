import { afterEach, expect, onTestFinished, test } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NOTIFICATION_EVENT_DESCRIPTIONS, notificationEventSchema } from '@canonry/canonry-contracts'

import { NotificationsSection } from '../src/components/project/NotificationsSection.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

const CREATED = {
  id: 'hook-1', projectId: 'p1', channel: 'webhook', url: 'https://hooks.example.com/canonry',
  urlDisplay: 'https://hooks.example.com/canonry', urlHost: 'hooks.example.com',
  events: ['mention.gained', 'mention.lost', 'citation.gained', 'citation.lost', 'review.negative'],
  enabled: true, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
}

function serve() {
  const posts: unknown[] = []
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url).split('?')[0]!
    if (path.endsWith('/projects/acme/notifications') && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      return jsonResponse(CREATED, 201)
    }
    if (path.endsWith('/projects/acme/notifications')) return jsonResponse([])
    return jsonResponse({ error: { code: 'NOT_FOUND', message: path } }, 404)
  }))
  return posts
}

test('the webhook form offers every event the server accepts, with both AI visibility signals selected', async () => {
  const posts = serve()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSection projectName="acme" />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Add an alert' }))

  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes).toHaveLength(notificationEventSchema.options.length)
  // Each event's wrapper carries the shared description, so hovering explains it.
  for (const event of notificationEventSchema.options) {
    expect(document.querySelector(`[title="${NOTIFICATION_EVENT_DESCRIPTIONS[event]}"]`), event).not.toBeNull()
  }
  const checked = (label: string) => (screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked
  expect(boxes.filter(box => box.checked).map(box => box.closest('label')!.textContent)).toEqual([
    'Mention gained', 'Mention lost', 'Citation gained', 'Citation lost',
  ])

  fireEvent.click(screen.getByRole('checkbox', { name: 'Bad review' }))
  expect(checked('Bad review')).toBe(true)
  fireEvent.change(screen.getByLabelText('Webhook address'), { target: { value: 'https://hooks.example.com/canonry' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add', exact: true }))

  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toEqual({ channel: 'webhook', url: 'https://hooks.example.com/canonry', events: CREATED.events })
  // The stored webhook row appears with its host and selected event groups.
  const rowButton = await screen.findByRole('button', { name: /hooks\.example\.com/ })
  expect(rowButton.textContent).toContain('AI answers, Google reviews')
})
