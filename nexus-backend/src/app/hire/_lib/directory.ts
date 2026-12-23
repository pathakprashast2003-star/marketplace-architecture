// Public directory data for the SEO pages (/hire/<category>/<city>) and /sitemap.xml.
// Reads go through the same database function as GET /api/creators (search_creators): only live creators
// with a complete-enough profile, in ranking order. A private folder: Next.js never serves files under `_lib`.
import { unstable_cache } from 'next/cache'
import { rpc } from '@/lib/db'
import { imgSrc } from '@/lib/images'
import { report } from '@/lib/observe'

export const SITE = 'https://usekinlo.com'

/** search_creators returns at most 50 rows per call and ignores offsets past 5000. */
export const PAGE_SIZE = 50
export const MAX_CREATORS = 5000

type Group = 'pro' | 'learn'
export type Category = { slug: string; path: string; label: string; group: Group }

// URL words for the backend category slugs (schemas.ts CATEGORIES). Labels match js/kinlo-public.js where they read
// well in "<label> creators in <city>"; teaching categories say "teachers".
export const CATEGORIES: readonly Category[] = [
  { slug: 'film', path: 'videography', label: 'Videography', group: 'pro' },
  { slug: 'aerial', path: 'drone', label: 'Drone & aerial', group: 'pro' },
  { slug: 'photo', path: 'photography', label: 'Photography', group: 'pro' },
  { slug: 'art', path: 'illustration', label: 'Art & illustration', group: 'pro' },
  { slug: 'd3', path: '3d-motion', label: '3D & motion', group: 'pro' },
  { slug: 'other', path: 'other-crafts', label: 'Other craft', group: 'pro' },
  { slug: 'class', path: 'classes', label: 'Class', group: 'learn' },
  { slug: 'pottery', path: 'pottery', label: 'Pottery', group: 'learn' },
  { slug: 'crochet', path: 'crochet', label: 'Crochet & knitting', group: 'learn' },
  { slug: 'painting', path: 'painting', label: 'Painting & drawing', group: 'learn' },
  { slug: 'cooking', path: 'cooking', label: 'Cooking & baking', group: 'learn' },
  { slug: 'music', path: 'music', label: 'Music', group: 'learn' },
]

export const categoryByPath = (path: string): Category | undefined => CATEGORIES.find((c) => c.path === path)
export const categoryBySlug = (slug: string): Category | undefined => CATEGORIES.find((c) => c.slug === slug)
export const people = (c: Category, n = 2): string => (c.group === 'learn' ? (n === 1 ? 'teacher' : 'teachers') : n === 1 ? 'creator' : 'creators')

const STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT',
  nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'puerto rico': 'PR',
}
const CODES = new Set(Object.values(STATES))

/** "Texas" / "tx" / "TX" -> "TX"; anything else is returned trimmed (or '' when empty). */
export function regionCode(region: string | null | undefined): string {
  const r = (region ?? '').trim().replace(/\s+/g, ' ')
  if (!r) return ''
  const up = r.replace(/\./g, '').toUpperCase()
  if (CODES.has(up)) return up
  return STATES[r.toLowerCase()] ?? r
}

export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '')
}

/** "Austin" + "Texas" -> "austin-tx". Empty when the city gives no usable slug. */
export function citySlug(city: string, region: string | null | undefined): string {
  const c = slugify(city)
  if (!c) return ''
  const r = slugify(regionCode(region))
  return r ? `${c}-${r}` : c
}

/** "Austin" + "Texas" -> "Austin, TX". */
export function cityLabel(city: string, region: string | null | undefined): string {
  const c = city.trim().replace(/\s+/g, ' ')
  const r = regionCode(region)
  return r ? `${c}, ${r}` : c
}

export const CITY_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/

export type Listing = {
  slug: string
  display_name: string
  headline: string | null
  category_slug: string
  city: string
  region: string | null
  starting_price_cents: number | null
  price_on_request: boolean
  avatar_src: string | null
}

type Row = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export function toListing(r: Row): Listing | null {
  const slug = str(r.slug)
  const name = str(r.display_name)
  const city = str(r.city)
  if (!/^[a-z0-9-]{3,80}$/.test(slug) || !name || !city) return null
  const cents = typeof r.starting_price_cents === 'number' && Number.isFinite(r.starting_price_cents) ? r.starting_price_cents : null
  return {
    slug,
    display_name: name,
    headline: str(r.headline) || null,
    category_slug: str(r.category_slug),
    city,
    region: str(r.region) || null,
    starting_price_cents: cents,
    price_on_request: r.price_on_request === true,
    avatar_src: imgSrc(r.avatar_path),
  }
}

/** "From $1,500" / "Price on request" / null. Same wording as KinloPublic.price. */
export function priceText(l: Pick<Listing, 'starting_price_cents' | 'price_on_request'>): string | null {
  if (l.price_on_request) return 'Price on request'
  if (l.starting_price_cents === null) return null
  const dollars = l.starting_price_cents / 100
  const text = dollars.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2, maximumFractionDigits: 2 })
  return `From $${text}`
}

export type Filter = { category?: string; city?: string }
export type Fetcher = (filter: Filter, offset: number, limit: number) => Promise<Row[]>

export const searchFetcher: Fetcher = async (filter, offset, limit) => {
  const rows = await rpc<Row[]>('search_creators', {
    p_q: null,
    p_category: filter.category ?? null,
    p_city: filter.city ?? null,
    p_remote: null,
    p_min_price: null,
    p_max_price: null,
    p_tag: null,
    p_limit: limit,
    p_offset: offset,
  })
  return Array.isArray(rows) ? rows : []
}

/**
 * Every live creator that matches, in ranking order, read 50 at a time. Stops at a short page, at the
 * `total` the database reports, or at `cap` (never more than MAX_CREATORS). Duplicate slugs (a ranking
 * change between pages) are dropped.
 */
export async function listCreators(filter: Filter, fetch: Fetcher = searchFetcher, cap = MAX_CREATORS): Promise<Listing[]> {
  const max = Math.max(0, Math.min(cap, MAX_CREATORS))
  const out: Listing[] = []
  const seen = new Set<string>()
  for (let offset = 0; offset < max; offset += PAGE_SIZE) {
    const rows = await fetch(filter, offset, Math.min(PAGE_SIZE, max - offset))
    for (const r of rows) {
      const l = toListing(r)
      if (l && !seen.has(l.slug)) {
        seen.add(l.slug)
        out.push(l)
      }
    }
    const total = Number(rows[0]?.total)
    if (rows.length < Math.min(PAGE_SIZE, max - offset)) break
    if (Number.isFinite(total) && offset + rows.length >= total) break
  }
  return out.slice(0, max)
}

/** How long the shared directory reads behind the /hire pages are kept (seconds). */
export const HIRE_DATA_SECONDS = 900

/**
 * listCreators through Next's data cache: one read per filter per 15 minutes, shared by every request and
 * server instance. The filter is part of the cache key; /hire pages only ever pass one of the 12 categories,
 * or a city name taken from that category's cached list (never a raw URL value), so the key space is bounded.
 * A failed read is not cached (and while refreshing, the last good copy keeps being served).
 */
export const cachedListCreators = unstable_cache(async (filter: Filter) => listCreators(filter), ['kinlo-directory-v1'], {
  revalidate: HIRE_DATA_SECONDS,
  tags: ['directory'],
})

type Lister = (filter: Filter) => Promise<Listing[]>

/** Server settings missing (e.g. a build or preview without Supabase): treated as "no data", not an error page. */
export function isConfigError(e: unknown): boolean {
  return e instanceof Error && /missing or has invalid settings/.test(e.message)
}

/** Runs a read; on any failure reports it (unless it is only missing settings) and returns null. */
export async function safely<T>(where: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn()
  } catch (e) {
    if (!isConfigError(e)) report(e, where)
    return null
  }
}

export type CityGroup = { slug: string; label: string; city: string; listings: Listing[] }

/** Groups listings by city slug (city + state), keeping ranking order inside each group. */
export function groupByCity(listings: Listing[]): Map<string, CityGroup> {
  const out = new Map<string, CityGroup>()
  for (const l of listings) {
    const slug = citySlug(l.city, l.region)
    if (!slug) continue
    let g = out.get(slug)
    if (!g) {
      g = { slug, label: cityLabel(l.city, l.region), city: l.city, listings: [] }
      out.set(slug, g)
    }
    g.listings.push(l)
  }
  return out
}

export type HirePage = {
  category: Category
  city: CityGroup
  /** Other categories with at least one creator in the same city. */
  nearbyCategories: Array<{ category: Category; count: number }>
  /** The same category in other cities, most creators first. */
  otherCities: Array<{ slug: string; label: string; count: number }>
}

/**
 * Everything one /hire/<category>/<city> page shows, or null when there is no such page (unknown category,
 * bad slug, or no live creator there). Two reads, both from the shared cache (cachedListCreators): the category
 * everywhere (grouped by city), and, only when the city slug is in that grouping, everything in that city.
 * A made-up city slug therefore costs no database read beyond the cached category list. `fetch` (tests)
 * reads directly, without the cache.
 */
export async function loadHirePage(categoryPath: string, citySlugParam: string, fetch?: Fetcher): Promise<HirePage | null> {
  const category = categoryByPath(categoryPath)
  if (!category || !CITY_SLUG.test(citySlugParam)) return null
  const list: Lister = fetch ? (f) => listCreators(f, fetch) : cachedListCreators
  const inCategory = groupByCity(await list({ category: category.slug }))
  const city = inCategory.get(citySlugParam)
  if (!city || city.listings.length === 0) return null

  const otherCities = [...inCategory.values()]
    .filter((g) => g.slug !== city.slug)
    .sort((a, b) => b.listings.length - a.listings.length || a.label.localeCompare(b.label))
    .slice(0, 24)
    .map((g) => ({ slug: g.slug, label: g.label, count: g.listings.length }))

  // search_creators matches the city name only, so creators in a same-named city in another state are filtered out here.
  const inCity = (await list({ city: city.city })).filter((l) => citySlug(l.city, l.region) === city.slug)
  const counts = new Map<string, number>()
  for (const l of inCity) counts.set(l.category_slug, (counts.get(l.category_slug) ?? 0) + 1)
  const nearbyCategories = CATEGORIES.filter((c) => c.slug !== category.slug && (counts.get(c.slug) ?? 0) > 0).map((c) => ({
    category: c,
    count: counts.get(c.slug) ?? 0,
  }))

  return { category, city, nearbyCategories, otherCities }
}

export type SitemapEntry = { loc: string; priority?: number; changefreq?: string }

export const STATIC_PAGES: SitemapEntry[] = [
  { loc: `${SITE}/`, priority: 1, changefreq: 'weekly' },
  { loc: `${SITE}/explore`, priority: 0.9, changefreq: 'daily' },
  { loc: `${SITE}/pricing`, priority: 0.7, changefreq: 'monthly' },
  { loc: `${SITE}/terms`, priority: 0.2, changefreq: 'yearly' },
  { loc: `${SITE}/privacy`, priority: 0.2, changefreq: 'yearly' },
]

/** Static pages + every live creator (/c/<slug>) + every /hire page that has at least one creator. */
export function sitemapEntries(listings: Listing[]): SitemapEntry[] {
  const out: SitemapEntry[] = [...STATIC_PAGES]
  const hire = new Set<string>()
  for (const l of listings) {
    out.push({ loc: `${SITE}/c/${l.slug}`, priority: 0.8, changefreq: 'weekly' })
    const c = categoryBySlug(l.category_slug)
    const city = citySlug(l.city, l.region)
    if (c && city) hire.add(`${SITE}/hire/${c.path}/${city}`)
  }
  for (const loc of [...hire].sort()) out.push({ loc, priority: 0.6, changefreq: 'weekly' })
  return out
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export function sitemapXml(entries: SitemapEntry[]): string {
  const urls = entries.map(
    (e) =>
      `  <url><loc>${xmlEsc(e.loc)}</loc>` +
      (e.changefreq ? `<changefreq>${e.changefreq}</changefreq>` : '') +
      (e.priority !== undefined ? `<priority>${e.priority.toFixed(1)}</priority>` : '') +
      `</url>`,
  )
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

/** JSON for a <script type="application/ld+json"> tag: "<" escaped so text can never close the tag. */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}
