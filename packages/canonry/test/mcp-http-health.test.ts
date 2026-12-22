import Fastify from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { mcpHttpHealth, mcpTransportPaths } from '../src/mcp-http.js'

function mountTransport(app: ReturnType<typeof Fastify>, prefix: string): void {
  for (const url of mcpTransportPaths()) {
    for (const method of ['POST', 'GET', 'DELETE'] as const) {
      app.route({ method, url: `${prefix}${url}`, handler: async () => ({}) })
    }
  }
}

it.each(['/api/v1', '/canonry/api/v1'])('checks all MCP segments under %s', async prefix => {
  const app = Fastify()
  onTestFinished(() => app.close())
  expect(mcpHttpHealth(app, prefix)).toEqual({ status: 'unavailable' })
  for (const url of mcpTransportPaths()) {
    app.post(`${prefix}${url}`, async () => ({}))
    app.get(`${prefix}${url}`, async () => ({}))
  }
  expect(mcpHttpHealth(app, prefix)).toEqual({ status: 'unavailable' })
  for (const url of mcpTransportPaths()) app.delete(`${prefix}${url}`, async () => ({}))
  await app.ready()
  expect(mcpHttpHealth(app, prefix)).toEqual({ status: 'available' })
  expect(mcpHttpHealth(app, '/wrong-prefix')).toEqual({ status: 'unavailable' })
})

it.each(['/', '/canonry/'])('reports hosted prerequisites and the exact instance URL under %s', async basePath => {
  const app = Fastify()
  onTestFinished(() => app.close())
  const prefix = `${basePath}api/v1`
  const authorizationPath = `${basePath}oauth/authorize`
  const hosted = { publicUrl: `https://tenant.example${basePath}`, hasAccounts: true, authorizationPath }
  expect(mcpHttpHealth(app, prefix, hosted)).toEqual({
    status: 'unavailable', hosted: { status: 'unavailable', reason: 'transport-unavailable' },
  })
  mountTransport(app, prefix)
  expect(mcpHttpHealth(app, prefix, hosted)).toEqual({
    status: 'available', hosted: { status: 'unavailable', reason: 'oauth-unavailable' },
  })
  app.get(authorizationPath, async () => ({}))
  for (const url of [authorizationPath, '/oauth/token', '/oauth/register']) app.post(url, async () => ({}))
  app.get('/.well-known/oauth-authorization-server', async () => ({}))
  app.get(`/.well-known/oauth-protected-resource${prefix}/mcp`, async () => ({}))
  // A sign-in page and token endpoint without the consent POST cannot authorize a client.
  expect(mcpHttpHealth(app, prefix, hosted)).toEqual({
    status: 'available', hosted: { status: 'unavailable', reason: 'oauth-unavailable' },
  })
  app.post(`${authorizationPath}/consent`, async () => ({}))
  await app.ready()
  expect(mcpHttpHealth(app, prefix, { ...hosted, hasAccounts: false })).toEqual({
    status: 'available', hosted: { status: 'unavailable', reason: 'account-required' },
  })
  expect(mcpHttpHealth(app, prefix, hosted)).toEqual({
    status: 'available', hosted: { status: 'ready', url: `https://tenant.example${prefix}/mcp` },
  })
  expect(mcpHttpHealth(app, prefix, { ...hosted, publicUrl: 'https://tenant.example/different-prefix/' })).toEqual({
    status: 'available', hosted: { status: 'unavailable', reason: 'public-path-mismatch' },
  })
  // Only vary the URL on an otherwise ready instance. A missing OAuth route
  // must not hide an unsafe URL, and the clean URL above is the control.
  if (basePath === '/canonry/') {
    for (const [publicUrl, reason] of [
      [undefined, 'public-url-required'],
      ['not-a-url', 'public-url-required'],
      ['https://user:secret@tenant.example/canonry/', 'public-url-required'],
      ['https://tenant.example/canonry/?key=secret', 'public-url-required'],
      ['https://tenant.example/canonry/#secret', 'public-url-required'],
      ['http://tenant.example/canonry/', 'https-required'],
      ['https://localhost/canonry/', 'public-host-required'],
      ['https://private.localhost/canonry/', 'public-host-required'],
      ['https://private.local/canonry/', 'public-host-required'],
      ['https://private/canonry/', 'public-host-required'],
      ['https://127.0.0.1/canonry/', 'public-host-required'],
      ['https://[::1]/canonry/', 'public-host-required'],
      ['https://192.168.1.10/canonry/', 'public-host-required'],
    ] as const) {
      expect(mcpHttpHealth(app, prefix, { ...hosted, publicUrl }), publicUrl).toEqual({
        status: 'available', hosted: { status: 'unavailable', reason },
      })
    }
  }
})

it('offers the Canonry plugin only on a ready instance, with this workspace', async () => {
  const app = Fastify()
  onTestFinished(() => app.close())
  const prefix = '/api/v1'
  const authorizationPath = '/oauth/authorize'
  mountTransport(app, prefix)
  app.get(authorizationPath, async () => ({}))
  for (const url of [authorizationPath, `${authorizationPath}/consent`, '/oauth/token', '/oauth/register']) app.post(url, async () => ({}))
  app.get('/.well-known/oauth-authorization-server', async () => ({}))
  app.get(`/.well-known/oauth-protected-resource${prefix}/mcp`, async () => ({}))
  await app.ready()
  const hosted = { publicUrl: 'https://tenant.example/', hasAccounts: true, authorizationPath }
  const gateway = 'https://mcp.example/mcp'

  // Blank workspace: the instance's public host, which the gateway accepts.
  expect(mcpHttpHealth(app, prefix, { ...hosted, plugin: { url: gateway } })).toEqual({
    status: 'available',
    hosted: { status: 'ready', url: 'https://tenant.example/api/v1/mcp', plugin: { gatewayUrl: gateway, workspace: 'tenant.example' } },
  })
  // An operator-named registry ID wins over the host, trimmed.
  expect(mcpHttpHealth(app, prefix, { ...hosted, plugin: { url: gateway, workspace: ' tenant-one ' } })).toEqual({
    status: 'available',
    hosted: { status: 'ready', url: 'https://tenant.example/api/v1/mcp', plugin: { gatewayUrl: gateway, workspace: 'tenant-one' } },
  })
  // No gateway, or one that is not a clean HTTPS URL: direct connection only.
  for (const plugin of [undefined, null, { url: 'http://mcp.example/mcp' }, { url: 'https://mcp.example/mcp?key=secret' }, { url: 'not-a-url' }]) {
    expect(mcpHttpHealth(app, prefix, { ...hosted, plugin })).toEqual({
      status: 'available', hosted: { status: 'ready', url: 'https://tenant.example/api/v1/mcp' },
    })
  }
  // Without hosted sign-in the plugin cannot sign anyone in, so it is not offered.
  expect(mcpHttpHealth(app, prefix, { ...hosted, hasAccounts: false, plugin: { url: gateway } })).toEqual({
    status: 'available', hosted: { status: 'unavailable', reason: 'account-required' },
  })
})
