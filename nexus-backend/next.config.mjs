
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Clean URLs -> pages, from the repo-root routes.json (the same list dev_server.py reads).
// The pages themselves are copied into public/ by scripts/sync-frontend.mjs before dev/build.
// '/' must beat src/app/page.tsx, so it goes in beforeFiles; everything else runs after real files,
// so /seller/dashboard.html etc. are served as they are. Unmatched paths render src/app/not-found.tsx (404).
function loadRoutes() {
  const here = dirname(fileURLToPath(import.meta.url))
  for (const file of [join(here, '..', 'routes.json'), join(here, 'routes.json')]) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(data.rewrites)) return data.rewrites
    } catch {
      // try the next place
    }
  }
  console.warn('next.config: routes.json not found; only / and /signup are mapped')
  return [
    { source: '/', destination: '/index.html' },
    { source: '/signup', destination: '/signup.html' },
  ]
}

// Content-Security-Policy inputs, made by scripts/sync-frontend.mjs (runs before dev/build): the sha256 of every
// inline <script> in the synced pages, and any inline event handlers left (onclick=...). The policy itself is
// built per request in src/middleware.ts (it adds a nonce for Next-rendered pages). While any inline handler
// is left the policy is sent as Content-Security-Policy-Report-Only (enforcing would break those buttons).
export function loadCspInputs(file = join(dirname(fileURLToPath(import.meta.url)), '.csp-hashes.json')) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const scriptHashes = Array.isArray(data.scriptHashes) ? data.scriptHashes.filter((h) => typeof h === 'string') : []
    const inlineHandlers = Array.isArray(data.inlineHandlers) ? data.inlineHandlers : []
    return { scriptHashes, reportOnly: inlineHandlers.length > 0, found: true }
  } catch {
    // Not synced yet: no inline script may run, so report only rather than break every page.
    return { scriptHashes: [], reportOnly: true, found: false }
  }
}

/** A Supabase origin that is not *.supabase.co (custom domain), for img-src / connect-src. */
function supabaseOrigin() {
  try {
    const u = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    return u.protocol === 'https:' ? u.origin : ''
  } catch {
    return ''
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Any host other than APP_URL's goes to APP_URL with the same path and query (308, so methods are kept).
 * Not when APP_URL is localhost, not on Vercel preview/development deployments, and never for hosts named
 * in ALLOWED_ORIGINS, localhost or 127.0.0.1. Stripe webhooks and cron calls are never redirected (they do
 * not follow redirects).
 */
export function hostRedirects(e = process.env) {
  let app
  try {
    app = new URL(e.APP_URL ?? '')
  } catch {
    return []
  }
  const local = ['localhost', '127.0.0.1', '[::1]']
  if (local.includes(app.hostname) || e.VERCEL_ENV === 'preview' || e.VERCEL_ENV === 'development') return []
  const hosts = new Set([app.hostname, ...local])
  for (const o of (e.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      hosts.add(new URL(o).hostname)
    } catch {
      // ignore a bad entry (env.ts refuses it at run time)
    }
  }
  return [
    {
      source: '/:path((?!api/stripe/webhook(?:/|$)|api/cron(?:/|$)).*)',
      missing: [{ type: 'host', value: `(?:${[...hosts].map(escapeRe).join('|')})` }],
      destination: `${app.origin}/:path`,
      permanent: true,
    },
  ]
}

const csp = loadCspInputs()
if (!csp.found) console.warn('next.config: .csp-hashes.json not found (run scripts/sync-frontend.mjs); CSP is report-only')

const routes = loadRoutes()
  .filter((r) => r && typeof r.source === 'string' && typeof r.destination === 'string')
  .map(({ source, destination }) => ({ source, destination }))

const config = {
  poweredByHeader: false,
  // Read by src/middleware.ts (inlined at build time).
  env: {
    KINLO_CSP_SCRIPT_HASHES: csp.scriptHashes.join(' '),
    KINLO_CSP_REPORT_ONLY: csp.reportOnly ? '1' : '0',
    KINLO_CSP_SUPABASE_ORIGIN: supabaseOrigin(),
  },
  // The 404 page reads public/not-found.html when it renders (per request, for the CSP nonce).
  outputFileTracingIncludes: { '/**': ['./public/not-found.html'] },
  async redirects() {
    return hostRedirects()
  },
  async rewrites() {
    return {
      beforeFiles: routes.filter((r) => r.source === '/'),
      afterFiles: routes.filter((r) => r.source !== '/'),
      fallback: [],
    }
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ]
  },
}

export default config
