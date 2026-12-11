import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

it('checks screenshot approval and the whole target list before sending the query to the API', async () => {
  const api = new ApiClient('https://fixture.invalid', 'cnry_operator', { skipProbe: true })
  const capture = vi.spyOn(api, 'cdpScreenshot').mockResolvedValue({
    results: [{ target: 'chatgpt', answerText: 'Birdwatching', screenshotPath: 'hike.png', citations: [] }],
  })
  const server = createCanonryMcpServer({ tiers: ['setup'], operator: true, clientFactory: () => api })
  const client = new Client({ name: 'cdp-targets', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  onTestFinished(async () => { await client.close(); await server.close() })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const call = (args: Record<string, unknown>) => client.callTool({
    name: 'canonry_cdp_screenshot', arguments: { query: 'weekend hikes', ...args },
  })
  for (const args of [
    { targets: ['chatgpt'] },
    { targets: ['gemini'], confirm: true },
    { targets: ['chatgpt', 'gemini'], confirm: true },
    { target: 'gemini', confirm: true },
  ]) {
    const denied = await call(args)
    expect(denied.isError).toBe(true)
    expect(denied.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  }
  expect(capture).not.toHaveBeenCalled()
  const approved = await call({ targets: ['chatgpt'], confirm: true })
  expect(approved.structuredContent).toMatchObject({ results: [{ target: 'chatgpt', answerText: 'Birdwatching' }] })
  expect(capture).toHaveBeenCalledExactlyOnceWith('weekend hikes', ['chatgpt'])
})
