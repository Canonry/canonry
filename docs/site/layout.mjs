import { sections, navigation, browserPath } from './guides.mjs'

const shapes = {
  search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
  menu: '<path d="M3 5h18M3 12h18M3 19h18"/>',
  arrow: '<path d="M6 18 18 6M6 6h12v12"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  home: '<path d="m3 10 9-7 9 7v10H3zM9 20v-7h6v7"/>',
  box: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M8 5l8 5"/>',
  grid: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  agent: '<rect x="3" y="7" width="18" height="13" rx="4"/><path d="M12 7V3m-2 0h4M8 12v3m8-3v3"/>',
  book: '<path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>',
  cli: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  api: '<path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 3l-4 18"/>',
  tool: '<circle cx="5" cy="6" r="3"/><circle cx="19" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M8 6h8m-9 3 4 6m6-6-4 6"/>',
}
function icon(name) {
  return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`
}
const symbols = {
  '/': 'home', '/quickstart': 'box', '/features': 'grid', '/directory': 'book', '/agents': 'agent', '/recipes': 'book',
  '/guides/ai-visibility-json': 'book', '/guides/multi-location': 'book',
  '/guides/competitor-citation-gaps': 'book', '/guides/crawlers-citations-referrals': 'book',
  '/cli': 'cli', '/api': 'api', '/tools': 'tool', '/handbook': 'book',
}
const artwork = `<svg class="art" viewBox="0 0 245 176" fill="none" aria-hidden="true">
  <defs><pattern id="dots" width="11" height="11" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1" fill="#d3dedb"/></pattern>
  <g id="tile" stroke-linejoin="round"><path d="M45 51v8l78 40 78-40v-8l-78 40Z" fill="#c2e9da"/>
  <path d="M45 51 123 11l78 40-78 40Z"/></g></defs>
  <rect width="245" height="176" fill="url(#dots)"/>
  <g stroke="#277c66" stroke-width="1.2"><use href="#tile" y="65" fill="#cbf5e6"/>
  <use href="#tile" y="34" fill="#e4fbf4"/><use href="#tile" y="3" fill="#f6fffb"/>
  <path d="M45 62v54m156-54v54m-78-14v51" stroke-dasharray="3 4"/></g>
  <g transform="matrix(.73 0 0 .60 92 28)"><image href="/icon.svg" width="84" height="84"/></g>
</svg>`

export function layout({ page, article, headings, origin, repository, version, escape: e }) {
  const path = page.path
  const canonical = origin + browserPath(path)
  const structuredData = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': path === '/' || path === '/directory' ? 'WebPage' : 'TechArticle',
    name: page.title,
    description: page.description,
    url: canonical,
    inLanguage: 'en',
    isPartOf: { '@type': 'WebSite', name: 'Canonry Open Source Docs', url: origin + '/' },
    publisher: { '@type': 'Organization', name: 'Canonry', url: 'https://canonry.ai/' },
    ...(page.dateModified && { dateModified: page.dateModified }),
  }).replaceAll('<', '\\u003c')
  const current = page.parent || path
  const index = navigation.findIndex(([href]) => href === current)
  const md = (path === '/' ? '/index' : path) + '.md'
  let group
  const nav = Object.entries(sections).map(([name, links]) => {
    if (links.some(([href]) => href === current)) group = name
    return `<h2>${e(name)}</h2>` + links.map(([href, label]) => {
      const symbol = symbols[href]
      return `<a href="${browserPath(href)}"${href === current ? ' aria-current="page"' : ''}>${symbol ? icon(symbol) : ''}${e(label)}</a>`
    }).join('')
  }).join('')
  const adjacent = (offset, label) => {
    const dest = navigation[index + offset]
    return dest ? `<a href="${browserPath(dest[0])}"><small>${label}</small>${e(dest[1])}</a>` : '<span></span>'
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(page.title)} · Canonry Open Source Docs</title>
<meta name="description" content="${e(page.description)}">
<link rel="canonical" href="${canonical}"><link rel="alternate" type="text/markdown" href="${origin}${md}">
<script type="application/ld+json">${structuredData}</script>
<link rel="index" type="application/json" href="/directory.json">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/style.css"><script type="module" src="/app.js"></script></head>
<body><a class="skip" href="#main">Skip to content</a>
<header><div class="bar">
<button id="menu" aria-label="Toggle navigation" aria-controls="nav" aria-expanded="false">${icon('menu')}</button>
<a class="brand" href="/"><img src="/icon.svg" width="32" height="32" alt="">Canonry<span>Docs</span></a>
<button id="find" aria-label="Search documentation">${icon('search')}<span>Search documentation</span><kbd>⌘ K</kbd></button>
<div class="out"><a href="https://github.com/Canonry/canonry">GitHub ${icon('arrow')}</a>
<a href="https://canonry.ai/">Canonry.ai ${icon('arrow')}</a></div></div></header>
<div class="shell"><nav id="nav" aria-label="Documentation"><p class="edition"><i></i>Open source <span>v${e(version)}</span></p>${nav}</nav>
<main id="main"><div class="crumb"><span>${e(group)} <b>/</b> ${page.parent ? `<a href="${browserPath(current)}">${e(navigation[index][1])}</a>` : e(navigation[index][1])}</span>
<button data-page="${md}">${icon('copy')}Copy page</button></div>
<article class="${path === '/directory' ? 'directory' : 'guide'}">${path === '/' ? artwork : ''}${article}${page.dateModified ? `\n<p>Last updated <time datetime="${e(page.dateModified)}">${e(page.dateModified)}</time></p>` : ''}</article>
<footer class="article-footer"><a href="${md}">View Markdown</a><a href="${repository}${page.source}">Source on GitHub ${icon('arrow')}</a></footer>
<div class="next">${adjacent(-1, '← Previous')}${adjacent(1, 'Next →')}</div></main>
<aside><h2>On this page</h2>${headings.map(h => `<a href="#${e(h.id)}">${e(h.title)}</a>`).join('')}
<hr><a href="${md}">View Markdown ${icon('arrow')}</a><a href="/llms.txt">Agent index ${icon('arrow')}</a>
<a href="${repository}${page.source}">View source ${icon('arrow')}</a></aside></div>
<footer class="site-footer"><div class="site-footer-inner">
<div class="site-footer-name"><div><img src="/icon.svg" width="32" height="32" alt="">Canonry</div>
<p>Open-source AEO and AI SEO platform</p></div>
<div><h2>Explore</h2><ul>
<li><a href="https://canonry.ai/">Website</a></li>
<li><a href="https://canonry.ai/open-source-platform">Open-source platform</a></li>
<li><a href="https://canonry.ai/blog">Blog</a></li>
</ul></div>
<div><h2>Developers</h2><ul>
<li><a href="https://github.com/Canonry/canonry">GitHub repository</a></li>
<li><a href="https://www.npmjs.com/package/@canonry/canonry">npm package</a></li>
</ul></div>
<div><h2>Follow Canonry</h2><ul>
<li><a href="https://discord.gg/8K9yY7GywJ">Discord</a></li>
<li><a href="https://www.linkedin.com/company/canonry/">LinkedIn</a></li>
<li><a href="https://www.youtube.com/@Canonry_AI">YouTube</a></li>
<li><a href="https://x.com/canonry_ai">X</a></li>
</ul></div>
</div></footer>
<dialog aria-label="Search documentation"><div class="query">${icon('search')}<input type="search" aria-label="Search" placeholder="Search guides, commands and tools"><button>Esc</button></div><div id="results"></div></dialog>
<div id="notice" role="status"></div></body></html>`
}
