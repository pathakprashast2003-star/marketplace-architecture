import './setup-env'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rpc: vi.fn(), cache: new Map<string, unknown>(), cacheOpts: [] as unknown[] }))
vi.mock('@/lib/db', () => ({ rpc: (...a: unknown[]) => state.rpc(...a) }))
// Next's data cache, faked: results kept by key parts + arguments; failures are not kept.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, parts: string[], opts: unknown) => {
    state.cacheOpts.push({ parts, opts })
    return async (...args: unknown[]) => {
      const key = JSON.stringify([parts, args])
      if (state.cache.has(key)) return state.cache.get(key)
      const v = await fn(...args)
      state.cache.set(key, v)
      return v
    }
  },
}))

import {
  CATEGORIES,
  citySlug,
  cityLabel,
  jsonLd,
  listCreators,
  loadHirePage,
  MAX_CREATORS,
  priceText,
  regionCode,
  sitemapEntries,
  sitemapXml,
  STATIC_PAGES,
  type Fetcher,
  type Filter,
} from '@/app/hire/_lib/directory'
import { GET as sitemapGET } from '@/app/sitemap.xml/route'
import { hirePageOr404, metadataFor, structuredData, words } from '@/app/hire/_lib/page-data'

type Row = Record<string, unknown>
const UUID = '11111111-1111-4111-8111-111111111111'
const row = (slug: string, category: string, city: string, region: string | null, extra: Row = {}): Row => ({
  slug, display_name: slug.replace(/-/g, ' '), headline: `Headline ${slug}`, category_slug: category, city, region,
  starting_price_cents: 150000, price_on_request: false, avatar_path: null, ...extra,
})

/** A fake search_creators over a fixed table: same filters (category, case-insensitive city), limit/offset, total. */
function fakeSearch(table: Row[]): Fetcher & { calls: Array<{ filter: Filter; offset: number; limit: number }> } {
  const calls: Array<{ filter: Filter; offset: number; limit: number }> = []
  const f = (async (filter: Filter, offset: number, limit: number) => {
    calls.push({ filter, offset, limit })
    const hits = table.filter(
      (r) => (!filter.category || r.category_slug === filter.category) && (!filter.city || String(r.city).toLowerCase() === filter.city.toLowerCase()),
    )
    return hits.slice(offset, offset + Math.min(limit, 50)).map((r) => ({ ...r, total: hits.length }))
  }) as unknown as Fetcher & { calls: typeof calls }
  f.calls = calls
  return f
}

describe('city slugs and labels', () => {
  it('uses two-letter state codes', () => {
    expect(regionCode('Texas')).toBe('TX')
    expect(regionCode('tx')).toBe('TX')
    expect(regionCode('N.Y.')).toBe('NY')
    expect(regionCode('new york')).toBe('NY')
    expect(regionCode('Ontario')).toBe('Ontario')
    expect(regionCode(null)).toBe('')
    expect(citySlug('Austin', 'Texas')).toBe('austin-tx')
    expect(citySlug('  San José ', 'CA')).toBe('san-jose-ca')
    expect(citySlug('St. Louis', 'Missouri')).toBe('st-louis-mo')
    expect(citySlug('Toronto', 'Ontario')).toBe('toronto-ontario')
    expect(citySlug('Austin', null)).toBe('austin')
    expect(citySlug('!!!', 'TX')).toBe('')
    expect(cityLabel('Austin', 'texas')).toBe('Austin, TX')
    expect(cityLabel('Austin', '')).toBe('Austin')
  })

  it('has one URL word per backend category, all unique', () => {
    expect(CATEGORIES.map((c) => c.slug)).toEqual(['film', 'aerial', 'photo', 'art', 'd3', 'other', 'class', 'pottery', 'crochet', 'painting', 'cooking', 'music'])
    expect(new Set(CATEGORIES.map((c) => c.path)).size).toBe(CATEGORIES.length)
    for (const c of CATEGORIES) expect(c.path).toMatch(/^[a-z0-9-]+$/)
  })

  it('formats prices like the front end', () => {
    expect(priceText({ starting_price_cents: 150000, price_on_request: false })).toBe('From $1,500')
    expect(priceText({ starting_price_cents: 4550, price_on_request: false })).toBe('From $45.50')
    expect(priceText({ starting_price_cents: null, price_on_request: true })).toBe('Price on request')
    expect(priceText({ starting_price_cents: null, price_on_request: false })).toBeNull()
  })
})

describe('listCreators', () => {
  it('reads 50 at a time until a short page', async () => {
    const table = Array.from({ length: 120 }, (_, i) => row(`creator-${i}`, 'film', 'Austin', 'TX'))
    const f = fakeSearch(table)
    const out = await listCreators({}, f)
    expect(out).toHaveLength(120)
    expect(f.calls.map((c) => c.offset)).toEqual([0, 50, 100])
  })

  it('stops at the cap and never asks past MAX_CREATORS', async () => {
    const table = Array.from({ length: 300 }, (_, i) => row(`creator-${i}`, 'film', 'Austin', 'TX'))
    const f = fakeSearch(table)
    expect(await listCreators({}, f, 120)).toHaveLength(120)
    expect(f.calls.map((c) => [c.offset, c.limit])).toEqual([[0, 50], [50, 50], [100, 20]])
    expect(MAX_CREATORS).toBe(5000)
  })

  it('stops when total is reached and drops duplicates and bad rows', async () => {
    const rows = [row('aaa', 'film', 'Austin', 'TX'), row('aaa', 'film', 'Austin', 'TX'), row('BAD SLUG', 'film', 'Austin', 'TX'), { slug: 'no-city' }]
    const f: Fetcher = async () => rows.map((r) => ({ ...r, total: 4 }))
    const out = await listCreators({}, f)
    expect(out.map((l) => l.slug)).toEqual(['aaa'])
  })

  it('builds the image link from avatar_path the same way the API does', async () => {
    const f = fakeSearch([row('with-img', 'film', 'Austin', 'TX', { avatar_path: `${UUID}/${UUID}.jpg` }), row('evil', 'film', 'Austin', 'TX', { avatar_path: '../x.jpg' })])
    const out = await listCreators({}, f)
    expect(out[0]?.avatar_src).toBe(`/api/img/${UUID}/${UUID}.jpg`)
    expect(out[1]?.avatar_src).toBeNull()
  })
})

describe('loadHirePage', () => {
  const table = [
    row('austin-film-1', 'film', 'Austin', 'Texas'),
    row('austin-film-2', 'film', 'austin', 'TX'),
    row('austin-photo', 'photo', 'Austin', 'TX'),
    row('austin-pottery', 'pottery', 'Austin', 'TX'),
    row('austin-mn-photo', 'photo', 'Austin', 'MN'), // same city name, other state
    row('dallas-film', 'film', 'Dallas', 'TX'),
    row('denver-film-1', 'film', 'Denver', 'CO'),
    row('denver-film-2', 'film', 'Denver', 'CO'),
  ]

  it('returns the creators, nearby categories and other cities', async () => {
    const p = await loadHirePage('videography', 'austin-tx', fakeSearch(table))
    expect(p).not.toBeNull()
    expect(p!.category.slug).toBe('film')
    expect(p!.city.label).toBe('Austin, TX')
    expect(p!.city.listings.map((l) => l.slug)).toEqual(['austin-film-1', 'austin-film-2'])
    expect(p!.nearbyCategories.map((c) => [c.category.path, c.count])).toEqual([['photography', 1], ['pottery', 1]])
    expect(p!.otherCities.map((c) => [c.slug, c.count])).toEqual([['denver-co', 2], ['dallas-tx', 1]])
  })

  it('is null for unknown categories, bad slugs and cities with no creators (no thin pages)', async () => {
    const f = fakeSearch(table)
    expect(await loadHirePage('film', 'austin-tx', f)).toBeNull() // backend slug is not a URL word
    expect(await loadHirePage('videography', 'Austin-TX', f)).toBeNull()
    expect(await loadHirePage('videography', '../etc', f)).toBeNull()
    expect(await loadHirePage('videography', 'boise-id', f)).toBeNull()
    expect(await loadHirePage('drone', 'austin-tx', f)).toBeNull()
  })

  it('default (cached) reads: a made-up city costs only the cached category list; data is shared between visits', async () => {
    state.cache.clear()
    state.rpc.mockReset().mockImplementation(async (_fn: string, a: Record<string, unknown>) =>
      fakeSearch(table)({ category: (a.p_category as string) ?? undefined, city: (a.p_city as string) ?? undefined }, a.p_offset as number, a.p_limit as number))
    expect(state.cacheOpts).toContainEqual({ parts: ['kinlo-directory-v1'], opts: { revalidate: 900, tags: ['directory'] } })
    expect(await loadHirePage('videography', 'atlantis-zz')).toBeNull()
    expect(state.rpc).toHaveBeenCalledTimes(1) // the category list only; never a scan for the made-up city
    expect(state.rpc.mock.calls[0]![1]).toMatchObject({ p_category: 'film', p_city: null })
    for (let i = 0; i < 20; i++) expect(await loadHirePage('videography', `nowhere-${i}`)).toBeNull()
    expect(state.rpc).toHaveBeenCalledTimes(1) // made-up slugs never reach the database again
    const p = await loadHirePage('videography', 'austin-tx')
    expect(p!.city.listings.map((l) => l.slug)).toEqual(['austin-film-1', 'austin-film-2'])
    expect(state.rpc).toHaveBeenCalledTimes(2) // + the city, now that the slug is known to exist
    await loadHirePage('videography', 'austin-tx')
    await loadHirePage('videography', 'denver-co')
    expect(state.rpc).toHaveBeenCalledTimes(3) // austin cached; denver's city list is the one new read
    state.rpc.mockReset()
  })

  it('throws when the database fails (the page turns that into a 404)', async () => {
    await expect(loadHirePage('videography', 'austin-tx', async () => { throw new Error('db down') })).rejects.toThrow('db down')
  })
})

describe('sitemap', () => {
  beforeEach(() => state.rpc.mockReset())

  it('lists static pages, creators and hire pages with at least one creator', async () => {
    const listings = await listCreators({}, fakeSearch([row('maya-films', 'film', 'Austin', 'TX'), row('clay-co', 'pottery', 'Portland', 'Oregon'), row('odd-one', 'nope', 'Austin', 'TX')]))
    const locs = sitemapEntries(listings).map((e) => e.loc)
    expect(locs.slice(0, STATIC_PAGES.length)).toEqual(STATIC_PAGES.map((e) => e.loc))
    expect(locs).toContain('https://usekinlo.com/c/maya-films')
    expect(locs).toContain('https://usekinlo.com/hire/videography/austin-tx')
    expect(locs).toContain('https://usekinlo.com/hire/pottery/portland-or')
    expect(locs.filter((l) => l.includes('/hire/'))).toHaveLength(2)
    const xml = sitemapXml(sitemapEntries(listings))
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    expect(sitemapXml([{ loc: 'https://usekinlo.com/a?b=1&c=<2>' }])).toContain('<loc>https://usekinlo.com/a?b=1&amp;c=&lt;2&gt;</loc>')
  })

  it('GET /sitemap.xml reads search_creators; static with a one-hour ISR (the query string cannot reach it)', async () => {
    const mod = await import('@/app/sitemap.xml/route')
    expect([mod.dynamic, mod.revalidate]).toEqual(['force-static', 3600])
    expect(sitemapGET.length).toBe(0) // never reads the request
    state.rpc.mockResolvedValueOnce([{ ...row('maya-films', 'film', 'Austin', 'TX'), total: 1 }])
    const res = await sitemapGET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/xml')
    const body = await res.text()
    expect(body).toContain('https://usekinlo.com/c/maya-films')
    expect(body).toContain('https://usekinlo.com/hire/videography/austin-tx')
    expect(state.rpc).toHaveBeenCalledWith('search_creators', expect.objectContaining({ p_limit: 50, p_offset: 0, p_category: null, p_city: null }))
  })

  it('a database failure at run time throws (Next keeps the last good copy) and is reported', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.rpc.mockRejectedValueOnce(new Error('db down'))
    await expect(sitemapGET()).rejects.toThrow('db down')
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('a database failure during the build lists the static pages (the build never fails over it)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')
    state.rpc.mockRejectedValueOnce(new Error('db down'))
    const res = await sitemapGET()
    vi.unstubAllEnvs()
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('<loc>https://usekinlo.com/pricing</loc>')
    expect(body).not.toContain('/c/')
    err.mockRestore()
  })

  it('missing server settings are not reported as errors', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.rpc.mockRejectedValueOnce(new Error('Server is missing or has invalid settings: NEXT_PUBLIC_SUPABASE_URL'))
    const res = await sitemapGET()
    expect(res.status).toBe(200)
    expect(err).not.toHaveBeenCalled()
    err.mockRestore()
  })
})

describe('jsonLd', () => {
  it('cannot close the script tag', () => {
    const s = jsonLd({ name: '</script><script>alert(1)</script> & co' })
    expect(s).not.toContain('</script')
    expect(s).not.toContain('<')
    expect(JSON.parse(s)).toEqual({ name: '</script><script>alert(1)</script> & co' })
  })
})

describe('/hire page data', () => {
  const table = [
    row('maya-films', 'film', 'Austin', 'Texas', { headline: 'Films </script><b>x</b>' }),
    row('austin-clay', 'pottery', 'Austin', 'TX'),
    row('denver-drone', 'film', 'Denver', 'CO'),
  ]

  it('builds the H1, intro, canonical, social tags and ItemList JSON-LD from real creators', async () => {
    const p = await hirePageOr404('videography', 'austin-tx', fakeSearch(table))
    const w = words(p)
    expect(w.h1).toBe('Videography creators in Austin, TX')
    expect(w.intro).toContain('1 videography creator in Austin, TX is listed on Kinlo.')
    expect(w.exploreUrl).toBe('/explore?category=film&city=Austin')
    const m = metadataFor(p)
    expect(m.title).toEqual({ absolute: 'Videography creators in Austin, TX · Kinlo' })
    expect(m.alternates.canonical).toBe('https://usekinlo.com/hire/videography/austin-tx')
    expect(m.openGraph.images[0]?.url).toBe('https://usekinlo.com/assets/og/kinlo-og.jpg')
    const [list, crumbs] = structuredData(p)
    expect(list).toMatchObject({ '@type': 'ItemList', numberOfItems: 1 })
    expect(list?.itemListElement?.[0]).toEqual({ '@type': 'ListItem', position: 1, url: 'https://usekinlo.com/c/maya-films', name: 'maya films' })
    expect(crumbs?.['@type']).toBe('BreadcrumbList')
    expect(jsonLd(list)).not.toContain('</script')
  })

  it('says "teachers" for class categories', async () => {
    const p = await hirePageOr404('pottery', 'austin-tx', fakeSearch(table))
    expect(words(p).h1).toBe('Pottery teachers in Austin, TX')
    expect(words(p).intro).toContain('about classes, dates and prices')
  })

  it('404s when there are no creators, and when the server has no database settings', async () => {
    await expect(hirePageOr404('drone', 'austin-tx', fakeSearch(table))).rejects.toMatchObject({ digest: expect.stringContaining('404') })
    const noConfig: Fetcher = async () => { throw new Error('Server is missing or has invalid settings: NEXT_PUBLIC_SUPABASE_URL') }
    await expect(hirePageOr404('videography', 'austin-tx', noConfig)).rejects.toMatchObject({ digest: expect.stringContaining('404') })
  })

  it('throws a plain error with no details when the database fails (ISR then keeps the last good copy)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down: Fetcher = async () => { throw new Error('db_error XX000: secret detail') }
    const e = await hirePageOr404('videography', 'austin-tx', down).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toBe('hire page data unavailable')
    expect((e as { digest?: string }).digest).toBeUndefined()
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })
})
