import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, posix } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import MarkdownIt from 'markdown-it'
import GithubSlugger from 'github-slugger'
import hljs from 'highlight.js/lib/common'
import { navigation, browserPath } from './guides.mjs'
import { references, version, webhookEvents } from './reference.mjs'
import { directory } from './directory.mjs'
import { layout } from './layout.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const origin = 'https://docs.canonry.ai'
const revision = /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? '') ? process.env.GITHUB_SHA : null
const repository = 'https://github.com/Canonry/canonry/blob/' + (revision ?? 'main') + '/'
const engines = JSON.parse(readFileSync('../../packages/canonry/package.json', 'utf8')).engines.node
const pages = new Map()
const assets = new Set()
const search = []
const files = []
function git(args) {
  try {
    return execFileSync('git', ['-C', '../..', ...args], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return ''
  }
}
const canReadHistory = git(['rev-parse', '--is-shallow-repository']) === 'false'
const lastModified = new Map()
function guideDate(source) {
  // Generated references have several inputs; a single source date would be misleading.
  if (!canReadHistory || !source.endsWith('.md')) return
  if (!lastModified.has(source)) {
    const date = git(['log', '-1', '--format=%cs', '--', source])
    lastModified.set(source, /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined)
  }
  return lastModified.get(source)
}
rmSync('dist', { force: true, recursive: true })
function asset(name, content) {
  if (!/^[\w./-]+$/.test(name) || name.includes('..') || assets.has('/' + name)) throw Error('Bad asset ' + name)
  mkdirSync(dirname('dist/' + name), { recursive: true })
  writeFileSync('dist/' + name, content)
  assets.add('/' + name)
  files.push(name)
}
function add(path, title, source, body, parent) {
  if (pages.has(path)) throw Error('Duplicate page ' + path)
  pages.set(path, { path, title, source, body, parent })
}
const counts = references(add, asset)
const catalogs = `This source version includes [${counts.commands} CLI commands](/cli), [${counts.operations} REST operations](/api) and [${counts.tools} registered MCP tools](/tools), including compatibility aliases. Availability depends on your configuration and access.`
add('/directory', 'Docs directory', 'docs/site/guides.mjs', '')
for (const [path, title, file] of navigation) {
  if (pages.has(path)) continue
  const source = file || 'docs' + path + '.md'
  const body = readFileSync('../../' + source, 'utf8').replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '')
    .trim().replace(/^<!-- Generated from [^\n]+ -->\s*/, '').replace(/^# [^\n]+\n/, '').replaceAll('{{engines}}', engines).replaceAll('{{catalogs}}', catalogs).trim()
  add(path, path === '/' ? 'Open-source AEO and AI SEO Platform' : title, source, body)
}
// The reference pages are generated; these two are written by hand. This build runs on every pull
// request, also where CI skips the test jobs.
const undocumented = [
  ...webhookEvents.filter(event => !new RegExp(`(?<![\\w.-])${event.replaceAll('.', '\\.')}(?![\\w-]|\\.\\w)`).test(pages.get('/handbook').body))
    .map(event => `webhook event ${event} in ${pages.get('/handbook').source}`),
  ...[...pages.values()].filter(page => page.parent === '/tools' && !pages.get('/features').body.includes(`(${page.path})`))
    .map(page => `MCP toolkit page ${page.path} in ${pages.get('/features').source}`),
]
if (undocumented.length) throw Error('Not in the docs (see docs/DOC_UPDATE.md):\n' + undocumented.join('\n'))
const listing = directory(pages, origin, repository, version, revision)
pages.get('/directory').body = listing.body
asset('directory.json', listing.json)
asset('llms.txt', listing.index)
const sources = new Map([...pages.values()].filter(p => p.source.endsWith('.md')).map(p => [p.source, p.path]))
const md = new MarkdownIt({ html: false, highlight(text, lang) {
  return ['bash', 'sh', 'shell', 'json', 'yaml', 'js', 'ts', 'sql', 'python'].includes(lang) && text.length < 16000
    ? hljs.highlight(text, { language: lang === 'shell' ? 'bash' : lang }).value : ''
} })
const escape = md.utils.escapeHtml
const fence = md.renderer.rules.fence
md.renderer.rules.fence = (tokens, i, options, env, self) => {
  if (tokens[i].info.trim() === 'mermaid') {
    return `<figure class="diagram"><div class="diagram-view" role="region" aria-label="Diagram" tabindex="0"></div><details open><summary>Diagram source</summary><div class="code"><div><span>mermaid</span><button data-copy>Copy</button></div>${fence(tokens, i, options, env, self)}</div></details></figure>`
  }
  return `<div class="code"><div><span>${escape(tokens[i].info.split(' ')[0] || 'Text')}</span><button data-copy>Copy</button></div>${fence(tokens, i, options, env, self)}</div>`
}
md.renderer.rules.table_open = () => '<div class="table"><table>'
md.renderer.rules.table_close = () => '</table></div>'

// Keep published feature-page fragments working after reorganizing the feature map.
const featureHeadingAliases = new Map([
  ['ai-visibility-research-and-competitors', 'measure-ai-visibility'],
  ['organic-search-indexing-and-site-audits', 'check-search-and-traffic'],
  ['content-cms-and-local-operations', 'improve-pages-and-campaigns'],
  ['agent-automation-and-operator-controls', 'automate-work'],
  ['complete-machine-readable-catalogs', 'explore-the-reference'],
])
md.renderer.rules.heading_open = (tokens, i, options, env, self) => {
  const alias = env.pagePath === '/features' && featureHeadingAliases.get(tokens[i].attrGet('id'))
  return self.renderToken(tokens, i, options) + (alias ? `<span id="${escape(alias)}"></span>` : '')
}


function normalizeLinks(page) {
  // Preserve shell, YAML, JSON and other literal blocks byte for byte.
  const lines = page.body.split('\n')
  const literal = new Set()
  for (const token of md.parse(page.body, {})) {
    if (token.type === 'fence' || token.type === 'code_block') {
      for (let n = token.map[0]; n < token.map[1]; n++) literal.add(n)
    }
  }
  return lines.map((line, n) => literal.has(n) ? line : line.replace(/^<a id="site-health-technical-aeo-compatibility"><\/a>$/, '').replace(/(!?)\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, image, label, href) => {
    if (/^(?:[a-z]+:|#|\/\/)/i.test(href)) return match
    const [file, anchor] = href.split('#')
    const source = posix.normalize(posix.join(dirname(page.source), file))
    const route = file.startsWith('/') ? file : sources.get(source)
    const url = route ? origin + (pages.has(route) ? browserPath(route) : route) : repository + source
    return `${image}[${label}](${url}${anchor ? '#' + anchor : ''})`
  })).join('\n')
}

for (const page of pages.values()) {
  const slugger = new GithubSlugger()
  const stem = page.path.slice(1) || 'index'
  page.markdown = '# ' + page.title + '\n\n' + normalizeLinks(page) + '\n'
  const tokens = md.parse(page.markdown, {})
  const headings = []
  let row
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'heading_open') {
      const title = tokens[i + 1].content.replaceAll('`', '')
      const id = slugger.slug(title)
      token.attrSet('id', id)
      if (token.tag === 'h2') headings.push({ title, id })
      row = { url: browserPath(page.path) + (token.tag === 'h1' ? '' : '#' + id), title, page: page.title, text: '' }
      search.push(row)
    } else if (token.type === 'inline') {
      if (tokens[i - 1]?.type !== 'heading_open' && row && row.text.length < 240) row.text += ' ' + token.content.slice(0, 240)
      for (const child of token.children ?? []) {
        const href = child.attrGet('href')
        if (href?.startsWith(origin + '/')) child.attrSet('href', href.slice(origin.length))
      }
    }
  }
  page.description = search.find(r => r.url === browserPath(page.path))?.text.trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`]/g, '').slice(0, 155) || page.title
  page.dateModified = guideDate(page.source)
  const article = md.renderer.render(tokens, md.options, { pagePath: page.path })
  asset(stem + '.md', page.markdown)
  asset(browserPath(page.path).slice(1) + 'index.html', layout({ page, article, headings, origin, repository, version, escape }))
}

const ordered = [...pages.values()].sort((a, b) => a.path.localeCompare(b.path))
asset('llms-full.txt', ordered.map(p => p.markdown).join('\n---\n\n'))
asset('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  ordered.map(p => `<url><loc>${origin}${browserPath(p.path)}</loc>${p.dateModified ? `<lastmod>${p.dateModified}</lastmod>` : ''}</url>`).join('\n') + '\n</urlset>')
asset('robots.txt', 'User-agent: *\nAllow: /\nSitemap: ' + origin + '/sitemap.xml\n')
asset('search.json', JSON.stringify(search))
for (const [name, src] of Object.entries({
  'app.js': 'app.js', 'style.css': 'style.css', 'icon.svg': '../../apps/web/public/canonry-icon.svg',
  'favicon.svg': '../../apps/web/public/canonry-icon-favicon.svg',
  'favicon-32.png': '../../apps/web/public/canonry-icon-32.png',
  'apple-touch-icon.png': '../../apps/web/public/canonry-icon-touch.png',
  'inter.woff2': 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  'mono.woff2': 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
  'inter-license.txt': 'node_modules/@fontsource-variable/inter/LICENSE',
  'mono-license.txt': 'node_modules/@fontsource/ibm-plex-mono/LICENSE',
})) asset(name, readFileSync(src))
writeFileSync('dist/files.json', JSON.stringify(files))
console.log({ version, pages: pages.size, ...counts })
