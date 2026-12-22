import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NOTIFICATION_EVENT_DESCRIPTIONS, notificationEventSchema } from '@canonry/canonry-contracts'

import { NotificationsSection } from '../src/components/project/NotificationsSection.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

const CREATED = {
  id: 'hook-1', projectId: 'p1', channel: 'webhook', url: 'https://hooks.example.com/canonry',
  urlDisplay: 'https://hooks.example.com/canonry', urlHost: 'hooks.example.com',
  events: ['mention.lost', 'mention.gained', 'citation.lost', 'citation.gained', 'review.negative'],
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
  render(<NotificationsSection projectName="acme" />)
  fireEvent.click(await screen.findByRole('button', { name: '+ Add webhook' }))

  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes).toHaveLength(notificationEventSchema.options.length)
  // Each event's label carries the shared description, so hovering explains it.
  for (const event of notificationEventSchema.options) {
    expect(document.querySelector(`label[title="${NOTIFICATION_EVENT_DESCRIPTIONS[event]}"]`), event).not.toBeNull()
  }
  const checked = (label: string) => (screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked
  expect(boxes.filter(box => box.checked).map(box => box.closest('label')!.textContent)).toEqual([
    'Citation lost', 'Citation gained', 'Mention lost', 'Mention gained',
  ])

  fireEvent.click(screen.getByRole('checkbox', { name: 'Negative review' }))
  expect(checked('Negative review')).toBe(true)
  fireEvent.change(screen.getByPlaceholderText('https://hooks.example.com/canonry'), { target: { value: 'https://hooks.example.com/canonry' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }))

  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toEqual({ channel: 'webhook', url: 'https://hooks.example.com/canonry', events: CREATED.events })
  // The stored webhook lists its events by label.
  expect(await screen.findByText('Mention lost')).toBeTruthy()
  expect(screen.getByText('Negative review')).toBeTruthy()
})

test('anchors the notifications section for the NextSteps link and stays safe without scrollIntoView', async () => {
  const originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  onTestFinished(() => {
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    window.history.replaceState(null, '', originalUrl)
  })
  serve()

  // Missing scrollIntoView (standard jsdom) must not throw when arriving on #notifications.
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: undefined })
  window.history.replaceState(null, '', '/settings#notifications')
  render(<NotificationsSection projectName="acme" />)
  const section = document.getElementById('notifications')
  expect(section?.tagName).toBe('SECTION')
  expect(section?.classList.contains('scroll-mt-24')).toBe(true)

  cleanup()
  const scrollIntoView = vi.fn()
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  render(<NotificationsSection projectName="acme" />)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
})

test('a linked Settings section anchors once more as the page settles, unless the reader moves first', () => {
  const originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  const scrollIntoView = vi.fn()
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    window.history.replaceState(null, '', originalUrl)
  })
  serve()
  const arrive = (hash: string) => {
    cleanup()
    scrollIntoView.mockClear()
    window.history.replaceState(null, '', `/settings${hash}`)
    render(<NotificationsSection projectName="acme" />)
  }

  // Only the section the link names moves the page.
  for (const hash of ['', '#scheduled-runs']) {
    arrive(hash)
    vi.advanceTimersByTime(1_000)
    expect(scrollIntoView, hash).not.toHaveBeenCalled()
  }
  // The sections above it load after the first jump and push it down.
  arrive('#notifications')
  expect(scrollIntoView).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1_000)
  expect(scrollIntoView).toHaveBeenCalledTimes(2)
  // Pulling a reader back would lose their place.
  for (const input of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    arrive('#notifications')
    fireEvent(window, new Event(input))
    vi.advanceTimersByTime(1_000)
    expect(scrollIntoView, input).toHaveBeenCalledTimes(1)
  }

  // A link followed on the same page changes only the hash.
  arrive('')
  window.history.replaceState(null, '', '/settings#notifications')
  fireEvent(window, new Event('hashchange'))
  expect(scrollIntoView).toHaveBeenCalledTimes(1)
})
