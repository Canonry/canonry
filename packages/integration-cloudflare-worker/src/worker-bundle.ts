import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

// tsup embeds the standalone module in the published CLI. Source-based API
// deployments build it lazily on first Worker generation.
declare const __CANONRY_BOT_AUTH_WORKER__: string | undefined
let source: string | undefined

export function webBotAuthSource(): string {
  if (typeof __CANONRY_BOT_AUTH_WORKER__ === 'string') return __CANONRY_BOT_AUTH_WORKER__
  return source ??= buildWebBotAuth(import.meta.dirname)
}

export function buildWebBotAuth(directory: string): string {
  const entry = resolve(directory, 'web-bot-auth.ts')
  const load = createRequire(entry)
  const { buildSync } = load('esbuild') as typeof import('esbuild')
  const apache = readFileSync(resolve(directory, '../Apache-2.0.txt'), 'utf8')
  const signatures = readFileSync(resolve(load.resolve('http-message-sig'), '../../LICENSE'), 'utf8').replaceAll('\r\n', '\n')
  const mit = readFileSync(resolve(load.resolve('structured-headers'), '../../LICENSE'), 'utf8')
  const bundle = buildSync({
    // A deployed workspace package has no repository-level tsconfig.
    tsconfigRaw: { compilerOptions: { alwaysStrict: true, verbatimModuleSyntax: true } },
    entryPoints: [entry], write: false, bundle: true, minify: true, target: 'es2022',
    platform: 'browser', format: 'iife', globalName: 'webBotAuth',
    // Keep the Node-only portions of the contracts barrel out of the Worker.
    alias: { '@canonry/canonry-contracts': resolve(load.resolve('@canonry/canonry-contracts'), '../retry.ts') },
    banner: { js: '/*! web-bot-auth, http-message-sig and jsonwebkey-thumbprint (Cloudflare), bundled and minified.\n' +
      apache + '\nhttp-message-sig\n' + signatures + '\nstructured-headers\n' + mit + '\n*/' },
  })
  return bundle.outputFiles[0]!.text
}
