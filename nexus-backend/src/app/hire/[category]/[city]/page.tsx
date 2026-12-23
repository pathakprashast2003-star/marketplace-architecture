import type { Metadata } from 'next'
import { jsonLd, people, priceText } from '../../_lib/directory'
import { loadPage, metadataFor, SHOWN, structuredData, words } from '../../_lib/page-data'

// /hire/<category>/<city-slug>, e.g. /hire/videography/austin-tx: live creators of one category in one city.
// Rendered per request, so Next can put the Content-Security-Policy nonce (src/middleware.ts) on its inline
// scripts; the data comes from a shared 15-minute cache (directory.ts cachedListCreators), so a visit costs no
// database read. 404 when there is no such page; see _lib/page-data.ts for how failures are handled.
export const dynamic = 'force-dynamic'

type Params = { category: string; city: string }
type Props = { params: Promise<Params> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category, city } = await params
  return metadataFor(await loadPage(category, city))
}

export default async function HireCityPage({ params }: Props) {
  const { category, city } = await params
  const page = await loadPage(category, city)
  const w = words(page)
  const shown = page.city.listings.slice(0, SHOWN)
  const structured = structuredData(page)

  return (
    <>
      <link rel="stylesheet" href="/css/explore.css?v=20" precedence="default" />
      <link rel="stylesheet" href="/css/legal.css?v=1" precedence="default" />
      <link rel="stylesheet" href="/css/hire.css?v=1" precedence="default" />
      <header>
        <nav className="nx-explore-nav lg-legal-nav" aria-label="Main Navigation">
          <a href="/" className="nx-nav-brand">
            <span className="nx-nav-brand-dot" aria-hidden="true" />
            <span>kinlo.</span>
          </a>
          <div className="nx-nav-links">
            <a href="/" className="nx-nav-link">Overview</a>
            <a href="/explore" className="nx-nav-link">Explore</a>
            <a href="/pricing" className="nx-nav-link">Pricing</a>
          </div>
          <div className="nx-nav-actions">
            <a href="/login" className="nx-nav-link">Log in</a>
            <a href="/#join" className="nx-nav-apply-btn"><span>Join as a creator</span><span aria-hidden="true">→</span></a>
          </div>
        </nav>
      </header>

      <main className="hr-main" data-hire-page={`${page.category.path}/${page.city.slug}`}>
        <nav className="hr-crumbs" aria-label="Breadcrumb">
          <a href="/">Kinlo</a><span aria-hidden="true">/</span>
          <a href="/explore">Explore</a><span aria-hidden="true">/</span>
          <span aria-current="page">{page.category.label} in {page.city.label}</span>
        </nav>
        <h1>{w.h1}</h1>
        <p className="hr-intro">{w.intro}</p>

        <section aria-labelledby="hr-list-title">
          <h2 id="hr-list-title">
            {w.n === 1 ? `1 ${w.who}` : `${w.n} ${w.who}`} in {page.city.label}
          </h2>
          <ul className="hr-grid">
            {shown.map((l) => {
              const price = priceText(l)
              return (
                <li key={l.slug}>
                  <a className="hr-card" href={`/c/${l.slug}`}>
                    {l.avatar_src ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img className="hr-avatar" src={l.avatar_src} alt="" width={56} height={56} loading="lazy" decoding="async" />
                    ) : (
                      <span className="hr-avatar hr-avatar-fallback" aria-hidden="true">{l.display_name.charAt(0).toUpperCase()}</span>
                    )}
                    <div className="hr-card-body">
                      <h3 className="hr-name">{l.display_name}</h3>
                      {l.headline ? <p className="hr-headline">{l.headline}</p> : null}
                      <p className="hr-meta">
                        {price ? <span className="hr-price">{price}</span> : null}
                        {price ? ' · ' : null}
                        {page.city.label}
                      </p>
                    </div>
                  </a>
                </li>
              )
            })}
          </ul>
          <p className="hr-more">
            {w.n > shown.length ? `Showing ${shown.length} of ${w.n}. ` : null}
            <a href={w.exploreUrl}>Search and filter on Explore →</a>
          </p>
        </section>

        {page.nearbyCategories.length > 0 ? (
          <section aria-labelledby="hr-nearby-title">
            <h2 id="hr-nearby-title">More on Kinlo in {page.city.label}</h2>
            <ul className="hr-links">
              {page.nearbyCategories.map(({ category: c, count }) => (
                <li key={c.slug}>
                  <a href={`/hire/${c.path}/${page.city.slug}`}>
                    {c.label} {people(c)} <span>{count}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {page.otherCities.length > 0 ? (
          <section aria-labelledby="hr-cities-title">
            <h2 id="hr-cities-title">{page.category.label} {people(page.category)} in other cities</h2>
            <ul className="hr-links">
              {page.otherCities.map((c) => (
                <li key={c.slug}>
                  <a href={`/hire/${page.category.path}/${c.slug}`}>
                    {c.label} <span>{c.count}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <p className="hr-note">Kinlo is a directory. Any agreement about work, classes or payment is made directly between you and the creator.</p>
      </main>

      <footer className="lg-foot">
        <span>© Kinlo</span>
        <a href="/explore">Explore</a>
        <a href="/pricing">Pricing</a>
        <a href="/terms">Terms</a>
        <a href="/privacy">Privacy</a>
        <a href="mailto:support@usekinlo.com">support@usekinlo.com</a>
      </footer>

      {structured.map((d, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(d) }} />
      ))}
    </>
  )
}
