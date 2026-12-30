import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import html from 'escape-html'

export const fontPath = '/assets/geist-latin-5.3.0.woff2'
export const font = readFileSync(createRequire(import.meta.url).resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'))
const mark = readFileSync(new URL('../assets/canonry-mark.svg', import.meta.url), 'utf8')

// The look of the MCP gateway's consent page (apps/mcp-gateway/src/consent.ts), after DESIGN.md.
const styles = `
@font-face {
  font-family: 'Geist'; font-style: normal; font-weight: 100 900; font-display: swap;
  src: url('${fontPath}') format('woff2');
}
:root {
  color-scheme: dark;
  --bg: hsl(0 0% 4%); --hover: hsl(0 0% 10%); --border: hsl(0 0% 18%); --border-strong: hsl(0 0% 53%);
  --text: hsl(0 0% 93%); --secondary: hsl(0 0% 63%); --accent-hover: hsl(0 0% 80%); --focus: hsl(210 100% 66%);
  font-family: 'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  font-synthesis: none; -webkit-font-smoothing: antialiased;
  background: var(--bg); color: var(--text);
}
* { box-sizing: border-box; }
body { margin: 0; font-size: 14px; line-height: 20px; }
main { min-height: 100vh; min-height: 100svh; display: flex; align-items: center; justify-content: center; padding: 48px 24px; }
.connection { width: 100%; max-width: 448px; min-width: 0; }
.brand { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 24px; font-size: 18px; line-height: 24px; font-weight: 600; }
.brand-icon, .brand-icon svg { display: block; width: 28px; height: 28px; }
.panel { border: 1px solid var(--border); border-radius: 6px; padding: 32px; }
h1 { margin: 0; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -.96px; }
p { margin: 0; color: var(--secondary); overflow-wrap: anywhere; }
h1 + p, p + p { margin-top: 8px; }
strong { color: var(--text); font-weight: 550; }
.permissions { margin-top: 24px; padding: 20px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.actions { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; margin-top: 24px; }
.button { min-height: 36px; border: 1px solid transparent; border-radius: 6px; padding: 7px 14px; font-weight: 500; text-align: center; text-decoration: none; transition: background-color 150ms ease-out, border-color 150ms ease-out; }
.primary { background: var(--text); color: var(--bg); }
.primary:hover { background: var(--accent-hover); }
.primary:active { background: var(--secondary); }
.secondary { border-color: var(--border); color: var(--text); }
.secondary:hover { background: var(--hover); border-color: var(--border-strong); }
.secondary:active { background: var(--border); }
.button:focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
@media (max-width: 480px) {
  main { padding: 32px 16px; align-items: flex-start; }
  .panel { padding: 24px; }
  .actions { grid-template-columns: minmax(0, 1fr); }
  .button { min-height: 44px; padding: 11px 14px; }
}
@media (pointer: coarse) { .button { min-height: 44px; padding: 11px 14px; } }
@media (prefers-reduced-motion: reduce) { .button { transition: none; } }
@media (forced-colors: active) { .button { border: 1px solid ButtonText; } }
`

function page(nonce: string, title: string, panel: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="theme-color" content="#0a0a0a">
<title>${html(title)} · Canonry</title>
<style nonce="${html(nonce)}">${styles}</style>
</head><body><main><div class="connection">
<div class="brand"><span class="brand-icon" aria-hidden="true">${mark}</span><span>Canonry</span></div>
<section class="panel" aria-labelledby="title">
${panel}
</section>
</div></main></body></html>`
}

/** Names the server that will receive the access, for a sign-in that ends on another computer. */
export function renderSignInPage(input: { nonce: string; provider: string; data: string; host: string; continueUrl: string; cancelUrl: string }): string {
  return page(input.nonce, `Sign in with ${input.provider}`, `<h1 id="title">Sign in with ${html(input.provider)}</h1>
<p>Canonry at <strong>${html(input.host)}</strong> asks to read your ${html(input.data)} data.</p>
<div class="permissions">
<p>Continue only if you know this address and started this sign-in there. Whoever runs it can read the data.</p>
<p>It cannot change anything in your ${html(input.provider)} account.</p>
</div>
<div class="actions"><a class="button primary" href="${html(input.continueUrl)}">Continue to ${html(input.provider)}</a><a class="button secondary" href="${html(input.cancelUrl)}">Cancel</a></div>`)
}

export function renderSignInEnded(nonce: string): string {
  return page(nonce, 'Sign-in ended', `<h1 id="title">This sign-in can't continue</h1>
<p>It expired, or another sign-in replaced it. Close this window and start again in Canonry.</p>`)
}
