import { expect, it } from 'vitest'
import { agentConversationCreateSchema, agentConversationListQuerySchema, agentConversationTitle } from '../src/agent.js'

it('titles conversations from human text with bounded whitespace and length', () => {
  expect(agentConversationTitle([])).toBe('New conversation')
  expect(agentConversationTitle(null)).toBe('New conversation')
  expect(agentConversationTitle(42)).toBe('New conversation')
  expect(agentConversationTitle('legacy-scalar-transcript')).toBe('New conversation')
  expect(agentConversationTitle([
    'legacy plain transcript line',
    null,
    42,
    [],
    { role: 'user', content: ['plain block', 99, null, { type: 'text', text: 'structured block' }] },
  ])).toBe('plain block structured block')
  expect(agentConversationTitle([{ role: 'user', content: '[system] sweep complete' }, { role: 'assistant', content: 'Ignore this' }, { role: 'user', content: [{ type: 'text', text: '  Explain\n London  ' }, { type: 'image', data: 'secret' }, { type: 'text', text: 'results' }] }])).toBe('Explain London results')
  expect(agentConversationTitle([{ role: 'user', content: 'a'.repeat(81) }])).toBe('a'.repeat(79) + '…')
  expect(agentConversationTitle([{ role: 'user', content: 'a'.repeat(80) }])).toBe('a'.repeat(80))
})
it('requires a stable creation ID and validates bounded archive pagination', () => {
  expect(agentConversationCreateSchema.safeParse({}).success).toBe(false)
  expect(agentConversationCreateSchema.safeParse({ id: 'not-an-id' }).success).toBe(false)
  expect(agentConversationListQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 })
  expect(agentConversationListQuerySchema.parse({ limit: '100', offset: '7' })).toEqual({ limit: 100, offset: 7 })
  expect(agentConversationListQuerySchema.safeParse({ offset: 1.5 }).success).toBe(false)
  const malformed = agentConversationListQuerySchema.safeParse({ limit: '1.0000000000000001', offset: '' })
  expect(malformed.error?.issues.map(({ code, path }) => [code, path])).toEqual([
    ['invalid_type', ['offset']], ['invalid_type', ['limit']],
  ])
})
