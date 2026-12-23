import { isConfigError, listCreators, sitemapEntries, sitemapXml, type Listing } from '@/app/hire/_lib/directory'
import { report } from '@/lib/observe'

// /sitemap.xml: static pages, every live creator profile and every /hire/<category>/<city> page with at least one
// creator. Static with ISR: built once, then rebuilt at most once an hour no matter how it is requested (the query
// string is ignored), so crawlers and bots cannot make it read the database. If the database cannot be read while
// rebuilding, the error is thrown so Next keeps serving the last good copy. With no database settings (a build or
// preview without Supabase) or a failure during the build itself, the static pages alone are listed.
export const dynamic = 'force-static'
export const revalidate = 3600
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(): Promise<Response> {
  let listings: Listing[] = []
  try {
    listings = await listCreators({})
  } catch (e) {
    if (!isConfigError(e)) {
      report(e, 'sitemap.creators')
      if (process.env.NEXT_PHASE !== 'phase-production-build') throw e
    }
  }
  return new Response(sitemapXml(sitemapEntries(listings)), {
    status: 200,
    headers: { 'content-type': 'application/xml; charset=utf-8' },
  })
}
