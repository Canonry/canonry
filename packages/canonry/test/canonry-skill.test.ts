import fs from 'node:fs'
import { DEFAULT_AI_CRAWLER_USER_AGENT_SUBSTRINGS } from '@canonry/canonry-integration-traffic'
import { expect, it } from 'vitest'

it('keeps the WordPress page-cache bypass lists in step with the traffic classifier', () => {
  const trafficReferencePath = new URL('../../../skills/canonry/references/server-side-traffic.md', import.meta.url)
  const trafficReference = fs.readFileSync(trafficReferencePath, 'utf-8')
  const fence = '```'
  const codeBlockAfter = (label: string, lang: string): string[] => {
    const start = trafficReference.indexOf(label)
    expect(start, label).toBeGreaterThanOrEqual(0)
    // The block must open right after the label's paragraph, so a missing block can't borrow a later one.
    const block = new RegExp(`^(?:(?!\\n\\n)[\\s\\S])*\\n\\n${fence}${lang}\\n([\\s\\S]*?)\\n${fence}`).exec(trafficReference.slice(start))
    expect(block, label).not.toBeNull()
    return block![1]!.split('\n')
  }
  // A cache plugin bypasses every user agent that contains one of its entries.
  const bypasses = (token: string, entry: string) => token.toLowerCase().includes(entry.toLowerCase())
  // Classic search crawlers stay cached on purpose; the reference says why.
  const cachedSearchCrawlers = ['Googlebot', 'bingbot/', 'DuckDuckBot', 'YandexBot/', 'Baiduspider']
  const aiAgents = DEFAULT_AI_CRAWLER_USER_AGENT_SUBSTRINGS.filter((token) => !cachedSearchCrawlers.includes(token))
  const entries = codeBlockAfter('**Which user-agents to exclude from the cache**', 'text')

  expect(aiAgents.filter((token) => !entries.some((entry) => bypasses(token, entry)))).toEqual([])
  expect(entries.filter((entry) => !aiAgents.some((token) => bypasses(token, entry)))).toEqual([])
  expect(cachedSearchCrawlers.filter((token) => entries.some((entry) => bypasses(token, entry)))).toEqual([])
  // WP Rocket's .htaccess rule matches only from the start of the user agent.
  expect(codeBlockAfter('**WP Rocket list:**', 'text')).toEqual(entries.map((entry) => `(.*)${entry}`))
  const wpSuperCachePattern = /preg_match\( '\/([^']+)\/i'/.exec(codeBlockAfter('**WP Super Cache snippet**', 'php').join('\n'))
  expect(wpSuperCachePattern?.[1]?.split('|')).toEqual(entries)
})
