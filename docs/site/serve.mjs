import { prefersMarkdown } from './edge.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = new URL('./dist/', import.meta.url)
const types = { md: 'text/markdown', html: 'text/html', css: 'text/css', js: 'text/javascript',
  txt: 'text/plain', xml: 'application/xml', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png' }

// Only serve names emitted by the builder. No user input reaches the filesystem.
const files = new Map(JSON.parse(readFileSync(new URL('files.json', root), 'utf8')).map(name => {
  const ext = name.split('.').at(-1)
  const body = readFileSync(new URL(name, root))
  return ['/' + name, { body, type: types[ext] + (ext === 'woff2' || ext === 'png' ? '' : '; charset=utf-8'),
    gzip: body.length > 1200 && ext !== 'woff2' ? gzipSync(body, { level: 4 }) : null }]
}))

export function docsServer() {
  return createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed')
      return
    }
    const path = req.url.split('?')[0].replace(/\/$/, '') || '/index'
    const stem = path.replace(/\.md$/, '')
    const html = stem === '/index' ? '/index.html' : stem + '/index.html'
    const page = files.has(html)
    const markdown = path.endsWith('.md') || prefersMarkdown(req.headers)
    const key = page ? (markdown ? stem + '.md' : html) : path
    const file = path.endsWith('.html') ? undefined : files.get(key)
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Page not found. See https://docs.canonry.ai/llms.txt')
      return
    }
    const zipped = file.gzip && req.headers['accept-encoding']?.split(',').some(s => s.trim() === 'gzip')
    const body = zipped ? file.gzip : file.body
    res.setHeader('Vary', page ? 'Accept, User-Agent, Accept-Encoding' : 'Accept-Encoding')
    if (page) {
      const base = 'https://docs.canonry.ai'
      const canonical = base + (stem === '/index' ? '/' : stem + '/')
      res.setHeader('Link', `<${canonical}>; rel="canonical", <${base}${stem}.md>; rel="alternate"; type="text/markdown"`)
    }
    if (zipped) res.setHeader('Content-Encoding', 'gzip')
    res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': body.length, 'Cache-Control': 'public, max-age=0, must-revalidate' })
    res.end(req.method === 'HEAD' ? undefined : body)
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) docsServer().listen(Number(process.env.PORT || 8080), '0.0.0.0')
