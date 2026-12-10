export function prefersMarkdown(headers) {
  const ranges = (headers.accept || '*/*').toLowerCase().split(',').map(item => {
    const [type, ...params] = item.trim().split(';')
    const q = Number(params.find(p => p.trim().startsWith('q='))?.split('=')[1] ?? 1)
    return { type: type.trim(), q: q >= 0 && q <= 1 ? q : 0 }
  })
  const weight = name => ranges.find(r => r.type === name)?.q
  const fallback = weight('text/*') ?? weight('*/*') ?? 0
  const md = weight('text/markdown') ?? fallback
  const html = weight('text/html') ?? fallback
  if (md !== html) return md > html
  if (weight('text/html') !== undefined) return false
  return md > 0 && (weight('text/markdown') !== undefined || /^curl\//i.test(headers['user-agent'] || ''))
}

// Optional Cloudflare Worker route in front of the Pages origin. Use the same
// media selection as local preview. Never forward a request to a different host.
export default {
  async fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname
    if (url.hostname !== 'docs.canonry.ai' || !['GET', 'HEAD'].includes(request.method) ||
      !/^\/(?:[\w-]+\/)*[\w-]*(?:\.md)?$/.test(path)) return fetch(request)
    const explicit = path.endsWith('.md')
    const markdown = explicit || prefersMarkdown({
      accept: request.headers.get('accept'), 'user-agent': request.headers.get('user-agent'),
    })
    if (markdown && !explicit) url.pathname = (path === '/' ? '/index' : path.replace(/\/$/, '')) + '.md'
    const response = await fetch(new Request(url, request))
    const headers = new Headers(response.headers)
    headers.append('Vary', 'Accept, User-Agent')
    if (markdown && response.ok) headers.set('Content-Type', 'text/markdown; charset=utf-8')
    return new Response(response.body, { status: response.status, headers })
  },
}
