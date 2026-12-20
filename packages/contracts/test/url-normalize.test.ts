import { describe, it, expect } from 'vitest'
import {
  brandLabelFromDomain,
  competitorLabelFromDomain,
  extractDomainsFromText,
  findOwnedUrlPrefix,
  normalizeOwnedUrlPrefix,
  hostMatchesAnyDomain,
  hostMatchesDomain,
  hostOf,
  normalizeUrlPath,
  stripTrackingUrlQuery,
  normalizeHostname,
  redactUrlPrivateFields,
  registrableDomain,
  textContainsDomain,
  URL_PATH_NORMALIZATION_VERSION,
} from '../src/url-normalize.js'

describe('redactUrlPrivateFields', () => {
  it('keeps the endpoint while removing credentials and opaque query and fragment values', () => {
    expect(redactUrlPrivateFields('https://account:password@proxy.example/v1?token=secret#private')).toEqual({ url: 'https://proxy.example/v1', redacted: true })
    expect(redactUrlPrivateFields('ws://localhost:9222/devtools?secret=value')).toEqual({ url: 'ws://localhost:9222/devtools', redacted: true })
    expect(redactUrlPrivateFields('http://localhost:11434/v1')).toEqual({ url: 'http://localhost:11434/v1', redacted: false })
  })

  it.each([undefined, null, '', 'private-token', 'file:///private/credentials', 'data:text/plain,secret'])('withholds a value that is not a network endpoint: %s', value => {
    expect(redactUrlPrivateFields(value)).toBeNull()
  })
})

describe('normalizeHostname', () => {
  it('preserves every DNS label when normalizing exact-host evidence scope', () => {
    expect(normalizeHostname(' WWW.Shop.Example.COM ')).toBe('www.shop.example.com')
    expect(normalizeHostname('shop.example.com')).toBe('shop.example.com')
  })
  it.each(['https://example.com', 'example.com/path', 'example.com:443', 'me@example.com', 'example.com?x=1', 'example.com#part', '-bad.example.com', 'example..com', 'example.com.', 'exa mple.com', '%65xample.com', '127.0.0.1', '2130706433'])('rejects non-host scope %s without widening it', input => {
    expect(normalizeHostname(input)).toBeNull()
  })
})

describe('hostOf', () => {
  it('extracts the host from a full URL, www-stripped and lowercased', () => {
    expect(hostOf('https://www.Example.com/blog/post?x=1')).toBe('example.com')
    expect(hostOf('http://News.EXAMPLE.org/a')).toBe('news.example.org')
  })

  it('accepts bare hostnames', () => {
    expect(hostOf('Example.com')).toBe('example.com')
    expect(hostOf('www.sub.example.com')).toBe('sub.example.com')
  })

  it('returns null for empty or unparseable input', () => {
    expect(hostOf(null)).toBe(null)
    expect(hostOf(undefined)).toBe(null)
    expect(hostOf('')).toBe(null)
    expect(hostOf('   ')).toBe(null)
    expect(hostOf('not a url')).toBe(null)
  })
})

describe('domain identity', () => {
  it('extracts the brand and registrable domain from stored URLs and multi-label suffixes', () => {
    const stored = 'https://www.offers.Roofquill.test:8080/foo?x=1'
    expect(registrableDomain(stored)).toBe('roofquill.test')
    expect(brandLabelFromDomain(stored)).toBe('roofquill')
    expect(registrableDomain('example.ai')).toBe('example.ai')
    expect(brandLabelFromDomain('example.ai')).toBe('example')
    expect(registrableDomain('https://news.bbc.co.uk/story')).toBe('bbc.co.uk')
    expect(brandLabelFromDomain('https://news.bbc.co.uk/story')).toBe('bbc')
    expect(registrableDomain('shop.example.com.au')).toBe('example.com.au')
    expect(registrableDomain('foo.bar.example.co.jp')).toBe('example.co.jp')
  })

  it('finds no brand or registrable domain in blank and single-label values', () => {
    expect(registrableDomain('   ')).toBe('')
    expect(brandLabelFromDomain('   ')).toBe('')
    expect(registrableDomain('localhost')).toBe('')
    expect(brandLabelFromDomain('localhost')).toBe('')
  })

  it('treats private-suffix tenants as separate domains', () => {
    expect(registrableDomain('docs.canonry.github.io')).toBe('canonry.github.io')
    expect(brandLabelFromDomain('docs.canonry.github.io')).toBe('canonry')
  })

  it('labels a stored competitor by its brand label, else by the stored domain', () => {
    expect(competitorLabelFromDomain('rivalhomes.example')).toBe('rivalhomes')
    expect(competitorLabelFromDomain('news.bbc.co.uk')).toBe('bbc')
    expect(competitorLabelFromDomain('localhost')).toBe('localhost')
    expect(competitorLabelFromDomain('10.0.0.1')).toBe('10.0.0.1')
  })

  it('matches only the same host or a real subdomain', () => {
    expect(hostMatchesDomain('https://docs.example.com/x', 'example.com')).toBe(true)
    expect(hostMatchesDomain('notexample.com', 'example.com')).toBe(false)
    expect(hostMatchesDomain('example.com.evil.test', 'example.com')).toBe(false)
  })

  it('matches any configured domain, normalizing URLs on both sides', () => {
    expect(hostMatchesAnyDomain('example.com', ['example.com'])).toBe(true)
    expect(hostMatchesAnyDomain('https://www.example.com', ['example.com'])).toBe(true)
    expect(hostMatchesAnyDomain('example.com', ['https://www.example.com'])).toBe(true)
    expect(hostMatchesAnyDomain('shop.alt.com', ['example.com', 'alt.com'])).toBe(true)
    expect(hostMatchesAnyDomain('competitor.com', ['example.com'])).toBe(false)
    expect(hostMatchesAnyDomain('example.com', ['shop.example.com'])).toBe(false)
    expect(hostMatchesAnyDomain('example.com', [])).toBe(false)
  })
})

describe('owned URL prefixes', () => {
  const repo = 'github.com/Canonry/canonry'
  const npm = 'npmjs.com/package/@canonry/canonry'
  it('stores display spelling and identifies exact repositories and packages across tracking links', () => {
    expect(normalizeOwnedUrlPrefix(' HTTPS://WWW.GitHub.com/Canonry/canonry/ ')).toBe(repo)
    expect(normalizeOwnedUrlPrefix('http://www.npmjs.com/package/@canonry/canonry')).toBe(npm)
    for (const url of [
      'https://github.com/Canonry/canonry',
      'https://github.com/Canonry/canonry?utm_source=openai',
      'https://github.com/%43anonry/canonry',
      'https://github.com:443/Canonry/canonry',
      'http://github.com:80/Canonry/canonry',
      'https://www.GitHub.com/canonry/CANONRY/blob/main/README.md?ref=docs#install',
    ]) expect(findOwnedUrlPrefix(url, [npm, repo])).toBe(repo)
    expect(findOwnedUrlPrefix('https://www.npmjs.com/package/@Canonry/canonry/v/7.147.3', [repo, npm])).toBe(npm)
    expect(findOwnedUrlPrefix('https://github.com/AINYC/canonry', [repo, 'github.com/AINYC/canonry'])).toBe('github.com/AINYC/canonry')
  })

  it('folds case on Unicode path segments without treating encoded slashes as separators', () => {
    const prefix = normalizeOwnedUrlPrefix('example.com/École')!
    expect(findOwnedUrlPrefix('https://example.com/%C3%A9cole/programme', [prefix])).toBe(prefix)
    expect(findOwnedUrlPrefix('https://example.com/école%2Fprogramme', [prefix])).toBeUndefined()
  })

  it.each([
    'github.com/Canonry', 'github.com/Canonry/agent-readiness', 'github.com/Canonry/aeo-audit/blob/main/README.md',
    'github.com/Canonry/canonry-fork', 'github.com/Canonryx/canonry', 'github.com/AINYC/canonry',
    'gist.github.com/Canonry/canonry', 'github.com/Canonry/canonry/../aeo-audit',
    'npmjs.com/package/@canonry/canonry-contracts', 'github.com/Canonry/canonry%2Ffork',
  ])('does not claim https://%s', path => {
    expect(findOwnedUrlPrefix('https://' + path, [repo, npm])).toBeUndefined()
  })
})

describe('domains in prose', () => {
  it('extracts full and bare domains without a hand-maintained TLD regex', () => {
    expect(extractDomainsFromText(
      'See example.com, https://docs.example.co.uk/path, and tenant.vercel.app.',
    )).toEqual(['example.com', 'docs.example.co.uk', 'tenant.vercel.app'])
  })

  it('does not treat email addresses or lookalike domains as a match', () => {
    expect(extractDomainsFromText('Email hello@example.com for help.')).toEqual([])
    expect(textContainsDomain('Use notexample.com instead.', 'example.com')).toBe(false)
  })

  it('recognizes an explicitly written domain or subdomain', () => {
    expect(textContainsDomain('Read https://docs.example.com/start.', 'example.com')).toBe(true)
  })
})

describe('normalizeUrlPath', () => {
  // The versioned repair vectors below own stored paths, including root,
  // trailing slashes, root index files, empty inputs, and the GA sentinel.
  it('returns null for absent fields', () => {
    expect(normalizeUrlPath(null)).toBeNull()
    expect(normalizeUrlPath(undefined)).toBeNull()
  })

  it('preserves path spelling and strips fragments with or without a query', () => {
    expect(normalizeUrlPath('/About')).toBe('/About')
    expect(normalizeUrlPath('/path/index.html')).toBe('/path/index.html')
    expect(normalizeUrlPath('/about/#section')).toBe('/about')
    expect(normalizeUrlPath('/about/?#section')).toBe('/about')
    expect(normalizeUrlPath('/page?keep=1#anchor')).toBe('/page?keep=1')
    expect(normalizeUrlPath('https://example.com/page#anchor')).toBe('/page')
    expect(normalizeUrlPath('https://example.com/page?utm_source=x#anchor')).toBe('/page')
    expect(normalizeUrlPath('https://example.com/')).toBe('/')
  })

  it('strips debug and tracking parameters on root', () => {
    expect(normalizeUrlPath('/?gtm_latency=1')).toBe('/')
    expect(normalizeUrlPath('/?fbclid=IwY2xjawSyntheticExampleClickIdv8iXGhBK8VYQNpKFzf9Hq5as1avpNMRSoDLZah3mGqWKAum6o0oS1BWF5Cbe_aem_lK6tKx62Ur3ZU-gepvfpTN')).toBe('/')
    expect(normalizeUrlPath('/?fbclid=foo&utm_source=newsletter')).toBe('/')
  })

  describe('strip-list policy', () => {
    it('strips the v= cache-buster and versioning noise', () => {
      // trailing slash collapses regardless of query; v= now stripped
      expect(normalizeUrlPath('/service-area/?v=3')).toBe('/service-area')
    })

    it('strips the click ID and the v= param', () => {
      expect(normalizeUrlPath('/service-area/?fbclid=foo&v=3')).toBe('/service-area')
    })

    it('strips all utm_* keys', () => {
      expect(
        normalizeUrlPath('/page?utm_source=x&utm_medium=y&utm_campaign=z&keep=ok'),
      ).toBe('/page?keep=ok')
    })

    it('strips Google Analytics linker keys', () => {
      expect(normalizeUrlPath('/page?_ga=2.1.x&_gl=foo&keep=1')).toBe('/page?keep=1')
    })

    it('strips Mailchimp keys', () => {
      expect(normalizeUrlPath('/page?mc_cid=a&mc_eid=b&keep=1')).toBe('/page?keep=1')
    })

    it('strips all duplicate occurrences of a stripped key', () => {
      expect(normalizeUrlPath('/?fbclid=A&fbclid=B')).toBe('/')
    })

    it('strips every documented click-ID flavor', () => {
      const stripped =
        '/page?fbclid=a&gclid=b&msclkid=c&ttclid=d&li_fat_id=e&igshid=f' +
        '&yclid=g&dclid=h&gbraid=i&wbraid=j&keep=ok'
      expect(normalizeUrlPath(stripped)).toBe('/page?keep=ok')
    })
  })

  it('sorts by key and preserves insertion order for repeated non-tracking keys', () => {
    expect(normalizeUrlPath('/page?tag=b&tag=a&keep=1')).toBe('/page?keep=1&tag=b&tag=a')
  })

  describe('parameters with no value', () => {
    it('preserves a flag-style parameter with no value', () => {
      expect(normalizeUrlPath('/page?flag')).toBe('/page?flag')
    })

    it('strips a stripped key even when valueless', () => {
      expect(normalizeUrlPath('/page?fbclid&keep=1')).toBe('/page?keep=1')
    })
  })

  describe('malformed artifacts', () => {
    it('strips common trailing garbage from GA/referrals', () => {
      expect(normalizeUrlPath('/aeo-methodology)')).toBe('/aeo-methodology')
      expect(normalizeUrlPath('/)&nbsp;open')).toBe('/')
      expect(normalizeUrlPath('/path.&nbsp;')).toBe('/path')
      expect(normalizeUrlPath('/path...')).toBe('/path')
    })

    it('strips CMS and versioning noise (WordPress-style examples)', () => {
      expect(normalizeUrlPath('/roof-coatings?preview=true&preview_id=1234&preview_nonce=abc')).toBe('/roof-coatings')
      expect(normalizeUrlPath('/service-area?v=3')).toBe('/service-area')
      expect(normalizeUrlPath('/path?ver=1.2.3')).toBe('/path')
    })
  })
})

describe('URL_PATH_NORMALIZATION_VERSION', () => {
  // Stored GA paths keep the normalization that wrote them, and startup only
  // repairs them again when this version increases. A change to any output
  // below needs a version bump: record the new outputs under the new version
  // and leave earlier versions' rows unchanged.
  const original = [
    ['', null],
    ['   ', null],
    ['/', '/'],
    ['(not set)', null],
    ['/index.html', '/'],
    ['/index.php', '/'],
    ['/about/', '/about'],
    ['/Blog/Post/', '/Blog/Post'],
    ['/docs//', '/docs'],
    ['/pricing?utm_source=chatgpt&utm_medium=referral', '/pricing'],
    ['/?fbclid=A', '/'],
    ['/?gclid=B&msclkid=C', '/'],
    ['/search?q=shoes&page=2', '/search?page=2&q=shoes'],
    ['/search?page=2&q=shoes', '/search?page=2&q=shoes'],
    ['/landing?ref&b=2&a=1', '/landing?a=1&b=2&ref'],
    ['/guide#section-2', '/guide'],
    ['/guide/?utm_campaign=x#top', '/guide'],
    ['https://www.example.com/Store/?b=2&a=1&utm_content=y', '/Store?a=1&b=2'],
    ['https://example.com', '/'],
    ['/blog/post).', '/blog/post'],
    ['/) open', '/'],
    ['/features&nbsp;page', '/features'],
    ['  /contact  ', '/contact'],
    ['http://[bad', null],
  ] as const
  const NORMALIZED_PATHS_BY_VERSION: Record<number, ReadonlyArray<readonly [string, string | null]>> = {
    1: original,
    2: [
      ...original,
      ['///', '/'],
      ['/index.html/', '/'],
      ['/p?tag=b&&tag=a&flag&flag=&a=one=two', '/p?a=one=two&flag&flag=&tag=b&tag=a'],
      ['/contact/?plan=team.&utm_source=qa', '/contact?plan=team.'],
      ['https://site.com/a?name=Research(UK)', '/a?name=Research(UK)'],
      ['/news?%75TM_medium=ref&keep=A%2BB', '/news?keep=A%2BB'],
    ],
  }

  it('pins normalizeUrlPath output to the stored-path repair version', () => {
    const golden = NORMALIZED_PATHS_BY_VERSION[URL_PATH_NORMALIZATION_VERSION]
    expect(golden, `record normalizeUrlPath outputs for version ${URL_PATH_NORMALIZATION_VERSION}`).toBeDefined()
    expect(
      golden!.map(([input]) => [input, normalizeUrlPath(input)]),
      'normalizeUrlPath output changed: bump URL_PATH_NORMALIZATION_VERSION so startup repairs stored GA paths',
    ).toEqual(golden)
    for (const [, stored] of golden!) expect(normalizeUrlPath(stored)).toBe(stored)
  })
})

it('strips escaped tracking keys and empty segments while preserving meaningful raw query bytes', () => {
  const query = (search: string) => stripTrackingUrlQuery(new URL('https://example.com/' + search))
  expect(query('?&utm_source=x&&')).toBe('')
  expect(query('?utm%5Fsource=x&ref%20id=a%2Bb&&x&x=&%75TM_medium=s')).toBe('?ref%20id=a%2Bb&x&x=')
  expect(query('?bad%=50%&utm_source=x')).toBe('?bad%=50%')
})
