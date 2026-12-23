import { listCreators, safely, sitemapEntries, sitemapXml } from '@/app/hire/_lib/directory'

// /sitemap.xml: static pages, every live creator profile and every /hire/<category>/<city> page with at least one
// creator. Built on request and cached by the CDN for an hour. If the database cannot be read, the static pages are
// still listed (status 200) and the answer is cached for five minutes only, so a short outage never serves an error.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(): Promise<Response> {
  const listings = await safely('sitemap.creators', () => listCreators({}))
  const body = sitemapXml(sitemapEntries(listings ?? []))
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': listings ? 'public, s-maxage=3600, stale-while-revalidate=86400' : 'public, s-maxage=300',
    },
  })
}
