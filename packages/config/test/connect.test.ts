import { expect, it } from 'vitest'
import { readConnectEnv } from '../src/connect.js'

const env = {
  CANONRY_CONNECT_ORIGIN: 'https://connect.canonry.ai',
  CANONRY_CONNECT_GOOGLE_CLIENT_ID: 'id',
  CANONRY_CONNECT_GOOGLE_CLIENT_SECRET: 'secret\n',
  CANONRY_CONNECT_TRUSTED_PROXIES: '1',
}

it('reads the sign-in service settings and refuses incomplete or unsafe ones', () => {
  expect(readConnectEnv({ ...env, PORT: '8080' })).toEqual({
    origin: 'https://connect.canonry.ai', google: { clientId: 'id', clientSecret: 'secret' }, sources: ['gsc', 'ga4'], trustedProxies: 1, host: '0.0.0.0', port: 8080,
  })
  // The running service still names Analytics from before Google approved it.
  expect(readConnectEnv({ ...env, CANONRY_CONNECT_PREVIEW: ' ga4 ' }).sources).toEqual(['gsc', 'ga4'])
  expect(() => readConnectEnv({ ...env, CANONRY_CONNECT_PREVIEW: 'ga4,gbp' })).toThrow('is not a Google source to preview. Use gsc, ga4.')
  // Bing is optional, but half of its app is a mistake.
  const bing = { CANONRY_CONNECT_BING_CLIENT_ID: 'bing-id', CANONRY_CONNECT_BING_CLIENT_SECRET: 'bing-secret\n' }
  expect(readConnectEnv({ ...env, ...bing }).bing).toEqual({ clientId: 'bing-id', clientSecret: 'bing-secret' })
  for (const key of Object.keys(bing)) expect(() => readConnectEnv({ ...env, ...bing, [key]: undefined })).toThrow('or neither')
  for (const key of Object.keys(env)) expect(() => readConnectEnv({ ...env, [key]: undefined })).toThrow()
  for (const origin of ['http://connect.canonry.ai', 'https://connect.canonry.ai/', 'https://connect.canonry.ai/google']) {
    expect(() => readConnectEnv({ ...env, CANONRY_CONNECT_ORIGIN: origin })).toThrow()
  }
  expect(readConnectEnv({ ...env, CANONRY_CONNECT_ORIGIN: 'http://localhost:4102' }).origin).toBe('http://localhost:4102')
})
