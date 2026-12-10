const { document, window } = globalThis
const $ = sel => document.querySelector(sel)
const menu = $('#menu')
const dialog = $('dialog')
const input = $('input')
const results = $('#results')
const current = $('#nav [aria-current]')
if (current.offsetTop > window.innerHeight - 100) $('#nav').scrollTop = current.offsetTop - 170

function toggle(open) {
  menu.setAttribute('aria-expanded', String(open))
  $('#nav').classList.toggle('open', open)
}
menu.onclick = () => toggle(!$('#nav').classList.contains('open'))
document.addEventListener('click', e => {
  if (!menu.contains(e.target)) toggle(false)
})
const anchors = Array.from(document.querySelectorAll('aside a[href^="#"]'))
const ids = anchors.map(a => document.getElementById(a.getAttribute('href').slice(1)))
let active
function highlight() {
  const link = anchors[Math.max(0, ids.findLastIndex(h => h.getBoundingClientRect().top < 118))]
  if (link === active) return
  active?.classList.remove('active')
  active = link
  active?.classList.add('active')
  if (active && (active.getBoundingClientRect().bottom > window.innerHeight || active.getBoundingClientRect().top < 80)) {
    $('aside').scrollTop = active.offsetTop - 100
  }
}
window.addEventListener('scroll', highlight, { passive: true })
highlight()

let timer
document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-copy],[data-page]')
  if (!btn) return
  const notice = $('#notice')
  try {
    const text = btn.dataset.page ? await fetch(btn.dataset.page).then(r => {
      if (!r.ok) throw Error()
      return r.text()
    }) : btn.closest('.code').querySelector('code').textContent
    await navigator.clipboard.writeText(text)
    notice.textContent = btn.dataset.page ? 'Markdown copied' : 'Code copied'
  } catch {
    notice.textContent = 'Clipboard unavailable. Select the text to copy it.'
  }
  clearTimeout(timer)
  timer = setTimeout(() => { notice.textContent = '' }, 2500)
})

let index
let selected
const normalize = value => value.toLowerCase().replace(/[_/-]/g, ' ')
function search() {
  if (!index) return
  const words = normalize(input.value.trim()).split(/\s+/)
  const matches = []
  for (const item of index) {
    if (!words.every(w => item.haystack.includes(w))) continue
    const score = words.reduce((sum, w) => sum + (item.heading.startsWith(w) ? 6 : item.heading.includes(w) ? 3 : 0), 0)
    matches.push({ item, score })
  }
  selected = 0
  results.replaceChildren()
  for (const { item } of matches.sort((a, b) => b.score - a.score).slice(0, 30)) {
    const a = document.createElement('a')
    a.href = item.url
    a.textContent = item.title
    const detail = document.createElement('small')
    detail.textContent = item.title === item.page ? item.url : item.page
    a.append(detail)
    results.append(a)
  }
  if (results.firstChild) results.firstChild.className = 'selected'
  else results.textContent = 'No matches. Try a shorter search.'
  results.scrollTop = 0
}
async function openSearch() {
  if (dialog.open) return
  toggle(false)
  dialog.showModal()
  input.value = ''
  input.focus()
  if (!index) {
    results.textContent = 'Loading documentation…'
    try {
      const rows = await fetch('/search.json').then(r => r.json())
      index = rows.map(r => ({ ...r, heading: normalize(r.title), haystack: normalize(r.page + ' ' + r.title + ' ' + r.text) }))
    } catch {
      results.textContent = 'Search is unavailable. Use the navigation or reopen search to retry.'
      return
    }
  }
  search()
}
$('#find').onclick = openSearch
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('kbd').textContent = 'Ctrl K'
input.oninput = search
dialog.onclick = e => {
  if (e.target === dialog || e.target.closest('button,a')) dialog.close()
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    toggle(false)
    if (dialog.open) {
      e.preventDefault()
      dialog.close()
    }
    return
  }
  if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !dialog.open)) {
    e.preventDefault()
    openSearch()
  }
  if (e.target !== input || !results.children.length) return
  if (e.key === 'Enter') results.children[selected].click()
  if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault()
    results.children[selected].className = ''
    selected = (selected + (e.key === 'ArrowUp' ? -1 : 1) + results.children.length) % results.children.length
    results.children[selected].className = 'selected'
    results.children[selected].scrollIntoView({ block: 'nearest' })
  }
})

// Keep the source visible until rendering succeeds, including when offline.
const diagrams = document.querySelectorAll('.diagram')
if (diagrams.length) {
  try {
    const { default: mermaid } = await import('https://cdn.jsdelivr.net/npm/mermaid@11.12.2/dist/mermaid.esm.min.mjs')
    await document.fonts.ready
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: 'Inter, system-ui, sans-serif' })
    for (const [i, diagram] of diagrams.entries()) {
      const view = diagram.querySelector('.diagram-view')
      try {
        const { svg } = await mermaid.render('diagram-' + i, diagram.querySelector('code').textContent, view)
        view.innerHTML = svg
        const graphic = view.querySelector('svg')
        if (graphic.getAttribute('aria-roledescription') === 'er') {
          graphic.style.minWidth = graphic.viewBox.baseVal.width + 'px'
          graphic.style.maxWidth = 'none'
        }
        diagram.querySelector('details').open = false
      } catch {
        view.replaceChildren()
        view.textContent = 'Diagram unavailable. View the source below.'
        diagram.querySelector('details').open = true
      }
    }
  } catch {
    // Network failures leave the original, copyable source available.
  }
}
