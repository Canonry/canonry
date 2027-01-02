// Only operator-facing guides are published. Keep design notes, PR evidence and tests off the site.
export const sections = {
  'Get started': [
    ['/', 'Overview', 'docs/site/overview.md'],
    ['/quickstart', 'Installation', 'docs/site/quickstart.md'],
    ['/features', 'All features & integrations', 'docs/site/features.md'],
    ['/directory', 'Docs directory'],
    ['/agents', 'For AI agents', 'docs/site/agents.md'],
    ['/recipes', 'Recipes', 'docs/site/recipes.md'],
  ],
  'Guides': [
    ['/guides/ai-visibility-json', 'AI mentions & citations as JSON'],
    ['/guides/multi-location', 'AI answers by city'],
    ['/guides/competitor-citation-gaps', 'Competitor gaps in AI answers'],
    ['/guides/crawlers-citations-referrals', 'AI crawlers, citations & referrals'],
  ],
  'Reference': [
    ['/cli', 'CLI reference'], ['/api', 'REST API'], ['/tools', 'MCP tools'],
    ['/handbook', 'CLI handbook', 'skills/canonry/references/canonry-cli.md'],
  ],
  'AI visibility': [
    ['/query-visibility', 'Queries & visibility'], ['/competitor-landscape', 'Competitors'],
    ['/owned-url-prefixes', 'Owned URL prefixes'],
    ['/sentiment', 'Sentiment'], ['/portfolios', 'Markets & portfolios', 'skills/aero/references/portfolio-analysis.md'],
    ['/discovery', 'Query discovery', 'skills/aero/references/aeo-discovery.md'],
    ['/analysis', 'Analyze answers', 'skills/canonry/references/aeo-analysis.md'],
    ['/batch-mode', 'Batch processing'], ['/report-retirement', 'Reporting changes'],
  ],
  'Agents & MCP': [
    ['/mcp', 'MCP setup'], ['/plugins', 'Codex & Claude Code'],
    ['/skills', 'Agent skills', 'docs/site/skills.md'],
    ['/operations', 'Operations guide', 'docs/agent-operations/v1.md'],
    ['/aero', 'Aero analyst', 'skills/aero/SKILL.md'],
    ...Object.entries({ 'getting-started': 'First conversation', orchestration: 'Orchestration',
      'regression-playbook': 'Investigate changes',
      reporting: 'Reporting', 'memory-patterns': 'Memory',
      'seo-analysis': 'SEO analysis', 'wordpress-elementor-mcp': 'Elementor MCP' })
      .map(([file, title]) => ['/aero/' + file, title, 'skills/aero/references/' + file + '.md']),
  ],
  'Providers': [
    ['/providers', 'Overview & setup', 'docs/providers/README.md'],
    ...Object.entries({ 'model-selection': 'Model selection', openai: 'OpenAI', claude: 'Claude',
      gemini: 'Gemini', perplexity: 'Perplexity', openrouter: 'OpenRouter', muse: 'Meta Muse',
      local: 'Local models', 'answer-services': 'Answer services', cloro: 'Cloro', dataforseo: 'DataForSEO', exa: 'Exa', parallel: 'Parallel' })
      .map(([name, title]) => ['/providers/' + name, title, 'docs/providers/' +
        (['cloro', 'dataforseo', 'exa', 'parallel'].includes(name) ? 'answer-services/' : '') + name + '.md']),
  ],
  'Search & traffic': [
    ['/seo-data', 'DataForSEO & rankings'], ['/site-health', 'Agent Readiness', 'skills/aero/references/site-health.md'],
    ['/server-traffic', 'Server-side traffic', 'skills/canonry/references/server-side-traffic.md'],
    ['/traffic', 'AI traffic tracking', 'skills/canonry/references/ai-traffic-tracking.md'],
    ['/cloudflare-traffic-setup', 'Cloudflare'], ['/google-search-console-setup', 'Search Console'],
    ['/google-analytics-setup', 'Google Analytics 4'], ['/web-analytics', 'Web analytics providers'],
    ['/web-analytics/amplitude', 'Amplitude'], ['/bing-webmaster-setup', 'Bing Webmaster Tools'],
    ['/indexing', 'Indexing', 'skills/canonry/references/indexing.md'],
  ],
  'Content, local & ads': [
    ['/wordpress-setup', 'WordPress setup'], ['/wordpress', 'WordPress publishing', 'skills/canonry/references/wordpress-integration.md'],
    ['/webflow-onboarding', 'Webflow onboarding'], ['/webflow-setup', 'Webflow publishing'],
    ['/business-profile', 'Google Business Profile', 'skills/canonry/references/google-business-profile.md'],
    ['/google-business-posts-and-review-events', 'Posts & reviews'], ['/google-marketing', 'Google Ads & GTM'],
    ['/social-stats', 'Social post stats'],
    ['/ads-workflows', 'Conversion workflows', 'skills/canonry/references/google-marketing.md'],
  ],
  'Self-hosting': [
    ['/deployment', 'Deployment'], ['/public-demo', 'Demo server'], ['/chatgpt-sign-in', 'ChatGPT sign-in'],
    ['/mcp-gateway-contract', 'MCP gateway'], ['/architecture', 'Architecture'], ['/data-model', 'Data model'],
  ],
}

// GitHub Pages serves each guide from its own directory, with a sibling .md file.
export const browserPath = path => path === '/' ? '/' : path + '/'
export const navigation = Object.values(sections).flat()
