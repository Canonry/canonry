import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { SourceLink } from '../src/components/shared/SourceLink.js'

afterEach(cleanup)

test('shows every recorded source without a duplicate title and links only HTTP(S) destinations', () => {
  const long = `https://hotel.example/rooms/${'ocean-view-'.repeat(20)}?arrival=2026-09-28&guests=2#availability`
  const http = 'HTTP://hotel.example/rooms'
  const suite = 'https://hotel.example/suite'
  const rooms = 'https://hotel.example/rooms'
  const unsafe = ['javascript:alert(1)', 'data:text/html,hello', 'mailto:hotel@example.com', '/relative-source', '//hotel.example/rooms']
  render(<ul>
    <li><SourceLink url={long} title="Hotel rooms" /></li>
    <li><SourceLink url={http} /></li>
    <li><SourceLink url={suite} title="" /></li>
    <li><SourceLink url={rooms} title={rooms} /></li>
    {unsafe.map(url => <li key={url}><SourceLink url={url} title="Recorded source" /></li>)}
  </ul>)

  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    `Hotel rooms ${long}`, http, suite, rooms, ...unsafe.map(url => `Recorded source ${url}`),
  ])
  const links = screen.getAllByRole('link')
  expect(links.map(link => link.getAttribute('href'))).toEqual([long, http, suite, rooms])
  for (const link of links) {
    expect(link.textContent).toBe(link.getAttribute('href'))
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  }
})
