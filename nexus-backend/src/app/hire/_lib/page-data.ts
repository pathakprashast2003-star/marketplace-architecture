// Data and words for one /hire/<category>/<city> page, kept out of page.tsx so they can be unit-tested.
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { report } from '@/lib/observe'
import { isConfigError, loadHirePage, people, SITE, type Fetcher, type HirePage } from './directory'

export const SHOWN = 48
export const OG_IMAGE = `${SITE}/assets/og/kinlo-og.jpg`

/**
 * The page's data. No such page (unknown category, bad slug, no creators) or no database settings (a preview
 * without Supabase) -> notFound() (404). The reads come from the shared data cache (directory.ts
 * cachedListCreators): a failed refresh keeps the last good copy. A database failure with nothing cached is
 * thrown as a plain error on purpose: Next answers its plain 500 page (no details), which search engines retry
 * instead of dropping the page (a 404 would drop it).
 */
export async function hirePageOr404(category: string, city: string, fetch?: Fetcher): Promise<HirePage> {
  let page: HirePage | null
  try {
    page = await loadHirePage(category, city, fetch)
  } catch (e) {
    if (isConfigError(e)) notFound()
    report(e, 'hire.page')
    throw new Error('hire page data unavailable')
  }
  if (!page) notFound()
  return page
}

/** Per request: generateMetadata and the page share one read. */
export const loadPage = cache((category: string, city: string) => hirePageOr404(category, city))

export const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export function words(p: HirePage) {
  const n = p.city.listings.length
  const who = people(p.category, n)
  const h1 = `${p.category.label} ${people(p.category)} in ${p.city.label}`
  const url = `${SITE}/hire/${p.category.path}/${p.city.slug}`
  const title = `${h1} · Kinlo`
  const description =
    `${n} ${lowerFirst(p.category.label)} ${who} in ${p.city.label} on Kinlo, each reviewed by a person. ` +
    'See their work and starting prices, and contact them directly. 0% commission.'
  const intro =
    `${n} ${lowerFirst(p.category.label)} ${who} in ${p.city.label} ${n === 1 ? 'is' : 'are'} listed on Kinlo. ` +
    'A person at Kinlo reviews every profile before it goes live. Open a profile to see their work, then ask them directly ' +
    (p.category.group === 'learn' ? 'about classes, dates and prices' : 'about dates, prices and what you need') +
    '. Kinlo takes no commission, and asking is free: you sign in with a one-time email code.'
  const exploreUrl = `/explore?category=${encodeURIComponent(p.category.slug)}&city=${encodeURIComponent(p.city.city)}`
  return { n, who, h1, url, title, description, intro, exploreUrl }
}

export function metadataFor(p: HirePage) {
  const w = words(p)
  return {
    title: { absolute: w.title },
    description: w.description,
    alternates: { canonical: w.url },
    openGraph: { type: 'website' as const, siteName: 'Kinlo', title: w.title, description: w.description, url: w.url, images: [{ url: OG_IMAGE, width: 1200, height: 630 }] },
    twitter: { card: 'summary_large_image' as const, title: w.title, description: w.description, images: [OG_IMAGE] },
  }
}

/** ItemList of the creators shown + BreadcrumbList. */
export function structuredData(p: HirePage) {
  const w = words(p)
  const shown = p.city.listings.slice(0, SHOWN)
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: w.h1,
      url: w.url,
      numberOfItems: shown.length,
      itemListElement: shown.map((l, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/c/${l.slug}`, name: l.display_name })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Kinlo', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Explore', item: `${SITE}/explore` },
        { '@type': 'ListItem', position: 3, name: w.h1, item: w.url },
      ],
    },
  ]
}
