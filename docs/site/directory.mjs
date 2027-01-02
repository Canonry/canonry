import { sections, browserPath } from './guides.mjs'

// Group guides in sidebar order and put the generated reference pages under their parent.
export function directory(pages, origin, repository, version, revision) {
  const groups = new Map(Object.entries(sections).map(([name, entries]) =>
    [name, entries.map(([path]) => pages.get(path))]))
  for (const [parent, name] of [['/cli', 'CLI commands'], ['/api', 'REST endpoints'], ['/tools', 'MCP toolkits']]) {
    groups.set(name, [...pages.values()].filter(p => p.parent === parent).sort((a, b) => a.title.localeCompare(b.title)))
  }

  const paths = new Set()
  const entries = []
  const guide = ['Browse the guides and reference for Canonry Open Source. Agents can read the [JSON directory](/directory.json) or the [Markdown index](/llms.txt).']
  const overview = pages.get('/').body.split('\n\n', 2).join(' ')
  const index = ['# Canonry Open Source', '> ' + overview + '\n\nSource version ' + version +
    '. Use explicit .md links for Markdown with curl or any HTTP client.',
    '[Directory JSON](' + origin + '/directory.json) · [All pages in one file](' + origin + '/llms-full.txt)']
  for (const [section, items] of groups) {
    const links = []
    const markdown = []
    for (const { title, path, source } of items) {
      if (paths.has(path)) throw Error('Duplicate directory entry ' + path)
      paths.add(path)
      const url = origin + browserPath(path)
      const raw = origin + (path === '/' ? '/index' : path) + '.md'
      entries.push({ title, section, url, markdown: raw, source: repository + source })
      if (path !== '/directory') links.push(`- [${title}](${path})`)
      markdown.push(`- [${title}](${raw})`)
    }
    guide.push('## ' + section, links.join('\n'))
    index.push('## ' + section, markdown.join('\n'))
  }
  if (paths.size !== pages.size) throw Error('Unlisted pages: ' + [...pages.keys()].filter(p => !paths.has(p)).join(', '))
  return {
    body: guide.join('\n\n'),
    index: index.join('\n\n') + '\n',
    json: JSON.stringify({
      schemaVersion: 1, product: 'Canonry Open Source', version, revision,
      catalogs: { cli: origin + '/cli.json', mcp: origin + '/tools.json', openapi: origin + '/openapi.json' },
      pages: entries,
    }),
  }
}
