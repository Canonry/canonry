import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { docsServer } from './serve.mjs'

test('the same real CLI page works across curl, browsers and agents without leaking representations', async t => {
  const app = docsServer().listen(0, '127.0.0.1')
  t.after(() => app.close())
  await once(app, 'listening')
  const url = 'http://127.0.0.1:' + app.address().port
  const get = (path, accept = '*/*', agent = 'curl/8.7.1', method = 'GET') =>
    fetch(url + path, { method, headers: { accept, 'user-agent': agent } })
  const path = '/cli/project'
  const responses = await Promise.all([
    get(path), get(path, 'text/html,application/xhtml+xml,*/*;q=0.8', 'Mozilla/5.0'),
    get(path + '.md', 'text/html', 'Mozilla/5.0'), get(path + '/?x=1', 'text/markdown', 'agent'),
    get(path, 'text/markdown;q=0.1,text/html'), get(path, 'text/markdown', 'agent', 'HEAD'),
  ])
  for (const [i, r] of responses.entries()) {
    assert.equal(r.status, 200)
    const html = i === 1 || i === 4
    assert.equal(r.headers.get('content-type'), (html ? 'text/html' : 'text/markdown') + '; charset=utf-8')
    assert.equal(r.headers.get('vary'), 'Accept, User-Agent, Accept-Encoding')
    const text = await r.text()
    if (i === 5) assert.equal(text, '')
    else {
      assert.match(text, html ? /^<!doctype html>/ : /^# cnry project\n/)
      assert.match(text, /project create/)
      assert.match(text, /--owned-domain/)
    }
  }
  for (const missing of ['/cli/project.html', '/missing.md', '/package.json', '/files.json', '/%2e%2e%2fserve.mjs']) {
    const r = await get(missing)
    assert.equal(r.status, 404)
    assert.match(await r.text(), /^Page not found/)
  }
  assert.equal((await get(path, '*/*', 'curl/8', 'POST')).status, 405)
  const index = await (await get('/llms.txt')).text()
  assert.match(index, /https:\/\/docs\.canonry\.ai\/providers\/cloro\.md/)
  const spec = await (await get('/openapi.json')).json()
  assert.ok(spec.paths['/api/v1/projects/{name}/runs'].get)
  const tools = await (await get('/tools.json')).json()
  assert.ok(tools.some(tool => tool.name === 'canonry_project_overview' && tool.inputSchema))
})

test('agents can distinguish preview support from parser flags on real project commands', async t => {
  const app = docsServer().listen(0, '127.0.0.1')
  t.after(() => app.close())
  await once(app, 'listening')
  const url = 'http://127.0.0.1:' + app.address().port
  const guide = await (await fetch(url + '/cli/project.md')).text()
  const create = guide.split('## cnry project create\n')[1].split('## cnry')[0]
  const update = guide.split('## cnry project update\n')[1].split('## cnry')[0]
  assert.doesNotMatch(create, /--dry-run/)
  assert.match(update, /--dry-run/)
  const cli = await (await fetch(url + '/cli.json')).json()
  const commands = cli.groups.find(g => g.root === 'project').commands
  assert.equal(commands.find(c => c.id === 'project.create').options.some(o => o.name === 'dry-run'), false)
  assert.equal(commands.find(c => c.id === 'project.update').supportsDryRun, true)
})

test('every sitemap URL has a discoverable Markdown response in both agent indexes', async t => {
  const app = docsServer().listen(0, '127.0.0.1')
  t.after(() => app.close())
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port
  const get = async (path, type) => {
    const response = await fetch(base + path)
    assert.equal(response.status, 200, path)
    assert.equal(response.headers.get('content-type').split(';')[0], type, path)
    return response.text()
  }
  const directory = JSON.parse(await get('/directory.json', 'application/json'))
  assert.equal(directory.schemaVersion, 1)
  const sitemap = await get('/sitemap.xml', 'application/xml')
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1])
  assert.deepEqual(directory.pages.map(p => p.url).sort(), urls.sort())
  const index = await get('/llms.txt', 'text/plain')
  const html = await get('/directory', 'text/html')
  const article = html.split('<article ')[1].split('</article>')[0]
  const raw = new Set()
  for (const page of directory.pages) {
    assert.ok(page.section && page.title)
    assert.equal(new URL(page.markdown).origin, 'https://docs.canonry.ai')
    assert.equal(new URL(page.url).origin, 'https://docs.canonry.ai')
    if (process.env.GITHUB_SHA) assert.ok(page.source.includes('/blob/' + process.env.GITHUB_SHA + '/'))
    assert.ok(index.includes('](' + page.markdown + ')'), page.markdown)
    const path = new URL(page.url).pathname
    if (path !== '/directory/') assert.ok(article.includes('href="' + path + '"'), page.url)
    assert.ok(path.endsWith('/'))
    const rendered = await get(path, 'text/html')
    assert.ok(rendered.includes('rel="canonical" href="' + page.url + '"'))
    assert.ok(rendered.includes('type="text/markdown" href="' + page.markdown + '"'))
    const markdown = await get(new URL(page.markdown).pathname, 'text/markdown')
    assert.equal(markdown.split('\n', 1)[0], '# ' + page.title)
    raw.add(page.markdown)
  }
  assert.equal(raw.size, urls.length)
  const cloro = directory.pages.find(p => p.title === 'Cloro')
  assert.equal(cloro.section, 'Providers')
  assert.match(await get(new URL(cloro.markdown).pathname, 'text/markdown'), /cloro:aimode/)
})

test('optional edge route selects the Markdown sibling and keeps non-doc requests intact', async t => {
  const { default: worker } = await import('./edge.mjs')
  const origin = 'https://docs.canonry.ai'
  const upstream = t.mock.method(globalThis, 'fetch', async request => {
    const { pathname, search } = new URL(request.url)
    if (pathname === '/missing.md') return new Response('Missing', { status: 404 })
    return new Response(pathname + search, { headers: { Vary: 'Accept-Encoding' } })
  })
  const get = (path, accept = '*/*', agent = 'curl/8.9') => worker.fetch(new Request(origin + path, {
    headers: { accept, 'user-agent': agent },
  }))
  for (const [path, target] of [['/', '/index.md'], ['/cli/', '/cli.md'], ['/providers/cloro?lang=en', '/providers/cloro.md?lang=en']]) {
    const r = await get(path)
    assert.equal(await r.text(), target)
    assert.equal(r.headers.get('content-type'), 'text/markdown; charset=utf-8')
    assert.equal(r.headers.get('vary'), 'Accept-Encoding, Accept, User-Agent')
  }
  assert.equal(await (await get('/cli/', 'text/html')).text(), '/cli/')
  assert.equal(await (await get('/cli/', 'text/markdown', 'agent')).text(), '/cli.md')
  assert.equal(await (await get('/directory.json')).text(), '/directory.json')
  assert.equal((await get('/missing')).status, 404)
  assert.ok(upstream.mock.calls.every(call => new URL(call.arguments[0].url).origin === origin))
})

test('architecture diagrams retain copyable source alongside render targets and Markdown', async () => {
  const { readFileSync } = await import('node:fs')
  const { JSDOM } = await import('jsdom')
  const document = new JSDOM(readFileSync(new URL('./dist/architecture/index.html', import.meta.url), 'utf8')).window.document
  const markdown = readFileSync(new URL('./dist/architecture.md', import.meta.url), 'utf8')
  const sources = [...markdown.matchAll(/```mermaid\n([\s\S]*?)```/g)].map(match => match[1])
  assert.ok(sources.length > 0)
  const diagrams = [...document.querySelectorAll('figure.diagram')]
  assert.equal(diagrams.length, sources.length)
  for (const [i, diagram] of diagrams.entries()) {
    assert.ok(diagram.querySelector('.diagram-view'))
    assert.equal(diagram.querySelector('code').textContent, sources[i])
    assert.ok(diagram.querySelector('details[open] [data-copy]'))
  }
})


test('authored guide dates agree across visible HTML, JSON-LD and the sitemap', async t => {
  const app = docsServer().listen(0, '127.0.0.1')
  t.after(() => app.close())
  await once(app, 'listening')
  const get = async (path, accept) => {
    const response = await fetch('http://127.0.0.1:' + app.address().port + path, { headers: { accept } })
    assert.equal(response.status, 200)
    return response.text()
  }
  const [guide, api, sitemap] = await Promise.all([
    get('/mcp/', 'text/html'), get('/api/', 'text/html'), get('/sitemap.xml', 'application/xml'),
  ])
  const jsonLd = html => JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])
  const mcpUrl = 'https://docs.canonry.ai/mcp/'
  const apiUrl = 'https://docs.canonry.ai/api/'
  const written = jsonLd(guide)
  const generated = jsonLd(api)
  assert.equal(written['@type'], 'TechArticle')
  assert.equal(written.url, mcpUrl)
  assert.equal(generated.url, apiUrl)
  assert.equal(generated.dateModified, undefined)
  assert.ok(sitemap.includes('<url><loc>' + apiUrl + '</loc></url>'))
  if (written.dateModified) {
    assert.match(written.dateModified, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(guide.includes('<time datetime="' + written.dateModified + '">' + written.dateModified + '</time>'))
    assert.ok(sitemap.includes('<url><loc>' + mcpUrl + '</loc><lastmod>' + written.dateModified + '</lastmod></url>'))
  } else {
    assert.ok(!process.env.GITHUB_ACTIONS, 'CI checkout should have guide history')
    assert.ok(sitemap.includes('<url><loc>' + mcpUrl + '</loc></url>'))
  }
})
