import { canonryGoogleAppSources, type GoogleConnectionType } from '@canonry/canonry-contracts'
import { z } from 'zod'

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

const origin = z.url().refine(value => {
  const parsed = new URL(value)
  return parsed.origin === value && (parsed.protocol === 'https:' || LOOPBACK_HOSTS.includes(parsed.hostname))
}, 'CANONRY_CONNECT_ORIGIN must be an https origin without a path, or a local one')

const connectEnvSchema = z.object({
  CANONRY_CONNECT_ORIGIN: origin,
  CANONRY_CONNECT_GOOGLE_CLIENT_ID: z.string().trim().min(1),
  CANONRY_CONNECT_GOOGLE_CLIENT_SECRET: z.string().trim().min(1),
  // Bing is optional, so that this version can run before its app exists. A half-set one is a mistake.
  CANONRY_CONNECT_BING_CLIENT_ID: z.string().trim().optional(),
  CANONRY_CONNECT_BING_CLIENT_SECRET: z.string().trim().optional(),
  // No default: a wrong count puts every visitor under one rate limit, or lets them pick their own.
  CANONRY_CONNECT_TRUSTED_PROXIES: z.string().trim().regex(/^\d$/).transform(Number),
  CANONRY_CONNECT_PREVIEW: z.string().optional().transform((value, ctx) => {
    try {
      return canonryGoogleAppSources(value)
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : String(error) })
      return z.NEVER
    }
  }),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4102),
}).refine(env => Boolean(env.CANONRY_CONNECT_BING_CLIENT_ID) === Boolean(env.CANONRY_CONNECT_BING_CLIENT_SECRET),
  'Set both CANONRY_CONNECT_BING_CLIENT_ID and CANONRY_CONNECT_BING_CLIENT_SECRET, or neither')

export interface ConnectConfig {
  /** The public address, such as `https://connect.canonry.ai`. */
  origin: string
  google: { clientId: string; clientSecret: string }
  /** Undefined until Canonry's Bing app is set up here. */
  bing?: { clientId: string; clientSecret: string }
  /** What an install may ask to read. */
  sources: GoogleConnectionType[]
  /** How many proxies in front of the service each add an address to `X-Forwarded-For`. */
  trustedProxies: number
  host: string
  port: number
}

/** Settings of `apps/connect`. It has no other configuration and reads no file. */
export function readConnectEnv(env: NodeJS.ProcessEnv): ConnectConfig {
  const parsed = connectEnvSchema.parse(env)
  const { CANONRY_CONNECT_BING_CLIENT_ID: bingId, CANONRY_CONNECT_BING_CLIENT_SECRET: bingSecret } = parsed
  return {
    origin: parsed.CANONRY_CONNECT_ORIGIN,
    google: { clientId: parsed.CANONRY_CONNECT_GOOGLE_CLIENT_ID, clientSecret: parsed.CANONRY_CONNECT_GOOGLE_CLIENT_SECRET },
    ...(bingId && bingSecret ? { bing: { clientId: bingId, clientSecret: bingSecret } } : {}),
    sources: parsed.CANONRY_CONNECT_PREVIEW,
    trustedProxies: parsed.CANONRY_CONNECT_TRUSTED_PROXIES,
    host: parsed.HOST,
    port: parsed.PORT,
  }
}
