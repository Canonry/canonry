import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  classifyMissingPath,
  classifyTrafficPath,
  segmentCrawlerHits,
  sumInfraHits,
  emptyCrawlerSegments,
  TrafficPathClasses,
  UNRECORDED_TRAFFIC_PATH,
  pathWithoutQuery,
} from '../src/traffic-path.js'

describe('classifyTrafficPath', () => {
  it('classifies content document paths as content', () => {
    expect(classifyTrafficPath('/')).toBe('content')
    expect(classifyTrafficPath('/about')).toBe('content')
    expect(classifyTrafficPath('/blog/my-post')).toBe('content')
    expect(classifyTrafficPath('/products/:id')).toBe('content')
    // trailing slash → directory-style page, still content
    expect(classifyTrafficPath('/blog/my-post/')).toBe('content')
    // explicit document extensions
    expect(classifyTrafficPath('/index.html')).toBe('content')
    expect(classifyTrafficPath('/page.php')).toBe('content')
    expect(classifyTrafficPath('/legacy.aspx')).toBe('content')
  })

  it('classifies sitemap variants as sitemap', () => {
    expect(classifyTrafficPath('/sitemap_index.xml')).toBe('sitemap')
    expect(classifyTrafficPath('/sitemap.xml')).toBe('sitemap')
    expect(classifyTrafficPath('/sitemap.xml.gz')).toBe('sitemap')
    expect(classifyTrafficPath('/sitemaps/posts-1.xml')).toBe('sitemap')
    expect(classifyTrafficPath('/news-sitemap.xml')).toBe('sitemap')
    // any *.xml is treated as a sitemap-class feed fetch, not content
    expect(classifyTrafficPath('/feed.xml')).toBe('sitemap')
    // extensionless sitemap conventions
    expect(classifyTrafficPath('/sitemap')).toBe('sitemap')
    expect(classifyTrafficPath('/sitemap_index')).toBe('sitemap')
    expect(classifyTrafficPath('/sitemap-index')).toBe('sitemap')
  })

  it('does not over-match content slugs that merely start with "sitemap"', () => {
    // a blog post about sitemaps is content, not a sitemap fetch
    expect(classifyTrafficPath('/sitemap-best-practices')).toBe('content')
    expect(classifyTrafficPath('/sitemapping-guide')).toBe('content')
    expect(classifyTrafficPath('/blog/sitemap-tips')).toBe('content')
  })

  it('keeps dotted content slugs (versions, usernames, SKUs) as content, not other', () => {
    // unrecognized dotted suffix → a content page, never dropped into "other"
    expect(classifyTrafficPath('/release-notes-3.14')).toBe('content')
    expect(classifyTrafficPath('/products/3.5mm-adapter')).toBe('content')
    expect(classifyTrafficPath('/u/jane.doe')).toBe('content')
    expect(classifyTrafficPath('/pricing/team.enterprise')).toBe('content')
    expect(classifyTrafficPath('/blog/next.js-13-guide')).toBe('content')
  })

  it('strips a trailing slash before classifying', () => {
    expect(classifyTrafficPath('/sitemap.xml/')).toBe('sitemap')
    expect(classifyTrafficPath('/styles/app.css/')).toBe('asset')
    expect(classifyTrafficPath('/robots.txt/')).toBe('robots')
    expect(classifyTrafficPath('/about/')).toBe('content')
    // bare root stays content
    expect(classifyTrafficPath('/')).toBe('content')
    expect(classifyTrafficPath('///')).toBe('content')
  })

  it('classifies robots / llms control files as robots', () => {
    expect(classifyTrafficPath('/robots.txt')).toBe('robots')
    expect(classifyTrafficPath('/llms.txt')).toBe('robots')
    expect(classifyTrafficPath('/llms-full.txt')).toBe('robots')
  })

  it('classifies static-asset extensions as asset', () => {
    for (const p of [
      '/styles/app.css',
      '/bundle.js',
      '/chunk.mjs',
      '/app.js.map',
      '/data.json',
      '/img/logo.png',
      '/photo.JPG',
      '/photo.jpeg',
      '/hero.webp',
      '/anim.gif',
      '/icon.svg',
      '/favicon.ico',
      '/font.woff',
      '/font.woff2',
      '/site.webmanifest',
    ]) {
      expect(classifyTrafficPath(p)).toBe('asset')
    }
  })

  it('classifies recognized non-page downloads / feeds as other', () => {
    expect(classifyTrafficPath('/whitepaper.pdf')).toBe('other')
    expect(classifyTrafficPath('/export.csv')).toBe('other')
    expect(classifyTrafficPath('/archive.zip')).toBe('other')
    expect(classifyTrafficPath('/notes.txt')).toBe('other')
    expect(classifyTrafficPath('/feed.rss')).toBe('other')
    expect(classifyTrafficPath('/report.xlsx')).toBe('other')
  })

  it('counts hits whose page was not recorded as other, not content', () => {
    expect(classifyTrafficPath(UNRECORDED_TRAFFIC_PATH)).toBe('other')
  })

  it('routes WordPress infrastructure and root API calls to other, not content', () => {
    // XML-RPC and cron carry a .php document extension but are pure polling
    expect(classifyTrafficPath('/xmlrpc.php')).toBe('other')
    expect(classifyTrafficPath('/wp-cron.php')).toBe('other')
    // WP REST API
    expect(classifyTrafficPath('/wp-json')).toBe('other')
    expect(classifyTrafficPath('/wp-json/wp/v2/posts')).toBe('other')
    expect(classifyTrafficPath('/wp-json/wp/v2/pages/:id')).toBe('other')
    expect(classifyTrafficPath('/wp-json/oembed/1.0/embed')).toBe('other')
    // RSS / comment feeds: extensionless, at /feed and /<path>/feed[/...]
    expect(classifyTrafficPath('/feed')).toBe('other')
    expect(classifyTrafficPath('/feed/')).toBe('other')
    expect(classifyTrafficPath('/blog/my-post/feed/')).toBe('other')
    expect(classifyTrafficPath('/comments/feed/')).toBe('other')
    expect(classifyTrafficPath('/feed/rss2/')).toBe('other')
    // API calls under a root /api/ folder
    expect(classifyTrafficPath('/api/track')).toBe('other')
    expect(classifyTrafficPath('/API/v1/users/:id/?page=2')).toBe('other')
    expect(classifyTrafficPath('/api/users/jane.doe')).toBe('other')
    expect(classifyTrafficPath('/api/users.php')).toBe('other')
    // files under /api/ keep their own class
    expect(classifyTrafficPath('/api/openapi.json')).toBe('asset')
    expect(classifyTrafficPath('/api/sitemap.xml')).toBe('sitemap')
    // pages about an API are still pages
    expect(classifyTrafficPath('/api')).toBe('content')
    expect(classifyTrafficPath('/api/')).toBe('content')
    expect(classifyTrafficPath('/api/fs.html')).toBe('content')
    expect(classifyTrafficPath('/docs/api/users')).toBe('content')
    expect(classifyTrafficPath('/api-pricing')).toBe('content')
  })

  it('does not over-match content slugs that merely contain "feed"', () => {
    expect(classifyTrafficPath('/news-feed')).toBe('content')
    expect(classifyTrafficPath('/feeds')).toBe('content')
    expect(classifyTrafficPath('/feedback')).toBe('content')
    expect(classifyTrafficPath('/blog/feed-reader-roundup')).toBe('content')
    expect(classifyTrafficPath('/products/cattle-feed')).toBe('content')
  })

  it('treats empty / missing paths as other (defensive fallback)', () => {
    expect(classifyTrafficPath('')).toBe('other')
    expect(classifyTrafficPath('   ')).toBe('other')
  })

  it('is case-insensitive and strips a stray query/hash', () => {
    expect(classifyTrafficPath('/ROBOTS.TXT')).toBe('robots')
    expect(classifyTrafficPath('/SITEMAP.XML')).toBe('sitemap')
    expect(classifyTrafficPath('/styles/APP.CSS')).toBe('asset')
    expect(classifyTrafficPath('/sitemap.xml?foo=bar')).toBe('sitemap')
    expect(classifyTrafficPath('/about#frag')).toBe('content')
  })
})

describe('segmentCrawlerHits', () => {
  it('conserves counts across content, infrastructure and other traffic on mixed stored paths', () => {
    const paths = [
      '/', '/blog/foo', '/sitemap_index.xml', '/news-sitemap.xml', '/robots.txt',
      '/styles/app.css', '/assets/main.js', '/report.pdf', '/blog/post/feed/', '/wp-json/wp/v2/pages/:id', '/xmlrpc.php',
    ]
    const count = fc.nat(10_000)
    const hits = fc.tuple(count, count, count, count, count, count, count, count, count, count, count)
    fc.assert(fc.property(hits, values => {
      const [home, blog, site, news, robots, css, js, pdf, feed, api, rpc] = values
      const rows = values.flatMap((n, i) => n > 0 ? [{ pathNormalized: paths[i]!, hits: n }] : [])
      const segments = segmentCrawlerHits(rows)
      expect(segments).toEqual({
        content: home + blog, sitemap: site + news, robots, asset: css + js, other: pdf + feed + api + rpc,
      })
      expect(segments.content + sumInfraHits(segments) + segments.other).toBe(values.reduce((a, b) => a + b, 0))
    }), {
      seed: 304, numRuns: 16,
      examples: [
        [[4, 6, 50, 12, 20, 3, 0, 5, 0, 0, 0]],
        [[0, 0, 100, 0, 40, 0, 7, 0, 0, 0, 0]],
        [[10, 0, 100, 0, 0, 0, 0, 0, 30, 25, 15]],
      ],
    })
  })

  it('returns an all-zero breakdown for no rows', () => {
    const empty = emptyCrawlerSegments()
    expect(empty).toEqual({ content: 0, sitemap: 0, robots: 0, asset: 0, other: 0 })
    expect(Object.keys(empty).sort()).toEqual(Object.values(TrafficPathClasses).sort())
    expect(segmentCrawlerHits([])).toEqual(empty)
    expect(sumInfraHits(empty)).toBe(0)
  })
})

describe('pathWithoutQuery', () => {
  it('drops the query string and fragment, keeping the root for a bare query', () => {
    expect(pathWithoutQuery('/?utm_source=chatgpt.com')).toBe('/')
    expect(pathWithoutQuery('/rooms/two-bedroom-suite?utm_source=chatgpt.com#book')).toBe('/rooms/two-bedroom-suite')
    expect(pathWithoutQuery('/index-isr')).toBe('/index-isr')
    expect(pathWithoutQuery('')).toBe('/')
  })
})

describe('classifyMissingPath', () => {
  it.each([
    ['page', ['/contact-us', '/', '/blog/storm-season', '/guide.pdf', '/old.html', '/services.php', '/blog/how-to-backup', '/env', '/configuration', '(path not recorded)']],
    ['site-file', ['/favicon.ico', '/apple-touch-icon.png', '/ads.txt', '/robots.txt', '/sitemap.xml', '/.well-known/security.txt', '/app.js', '/blog/feed/']],
    ['probe', ['/.env', '/.git/config', '/app/.env.production', '/wp-config.php.bak', '/wp-login.php', '/wp-admin/', '/backup.sql', '/backup.zip', '/db.tar.gz', '/vendor/phpunit/x.php', '/.ENV?x=1']],
  ])('reads a missing address as a %s', (kind, paths) => {
    for (const path of paths) expect(classifyMissingPath(path), path).toBe(kind)
  })
})
