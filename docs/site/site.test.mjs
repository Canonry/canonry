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
