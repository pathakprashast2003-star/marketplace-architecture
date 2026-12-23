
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

const routes = loadRoutes()
  .filter((r) => r && typeof r.source === 'string' && typeof r.destination === 'string')
  .map(({ source, destination }) => ({ source, destination }))

const config = {
  poweredByHeader: false,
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
