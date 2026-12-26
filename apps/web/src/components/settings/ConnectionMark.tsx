import type { LucideIcon } from 'lucide-react'
import { ProviderNames } from '@canonry/canonry-contracts'

import bing from './marks/bing.svg'
import chrome from './marks/chrome.svg'
import claude from './marks/claude.svg'
import gemini from './marks/gemini.svg'
import google from './marks/google.svg'
import openai from './marks/openai.svg'
import perplexity from './marks/perplexity.svg'

const marks = new Map([
  ['google', google],
  ['bing', bing],
  ['browser-connection', chrome],
  ['provider-' + ProviderNames.claude, claude],
  ['provider-' + ProviderNames.gemini, gemini],
  ['provider-' + ProviderNames.openai, openai],
  ['provider-' + ProviderNames.perplexity, perplexity],
])

export function ConnectionMark({ id, fallback: Icon, large = false }: { id: string; fallback: LucideIcon; large?: boolean }) {
  const src = marks.get(id)
  const size = large ? 'size-8 shrink-0' : 'size-[18px] shrink-0'
  if (!src) return <Icon aria-hidden="true" className={size + ' text-secondary'} />
  if (src === openai) return <span aria-hidden="true" className={size + ' bg-current text-heading'} style={{ mask: `url("${src}") center / contain no-repeat` }} />
  return <img src={src} className={size} aria-hidden="true" alt="" />
}
