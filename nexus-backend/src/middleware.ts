import { NextResponse, type NextRequest } from 'next/server'
import { buildCsp, cspHeaderName } from '@/lib/csp'

// Sets the Content-Security-Policy on every page (see lib/csp.ts). Next reads the nonce from the request's
// CSP header and puts it on the inline scripts it renders (the /hire pages and the 404 page are rendered per
// request for this). The hashes and the mode are fixed at build time by next.config.mjs (from .csp-hashes.json).
export function middleware(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const policy = buildCsp({
    nonce,
    scriptHashes: (process.env.KINLO_CSP_SCRIPT_HASHES ?? '').split(' ').filter(Boolean),
    supabaseOrigin: process.env.KINLO_CSP_SUPABASE_ORIGIN || null,
    dev: process.env.NODE_ENV !== 'production',
  })
  // Under `next dev` the policy only reports: hashes are fixed when the dev server starts, and pages change.
  const name = cspHeaderName(process.env.KINLO_CSP_REPORT_ONLY === '1' || process.env.NODE_ENV !== 'production')
  const headers = new Headers(req.headers)
  headers.delete('content-security-policy')
  headers.delete('content-security-policy-report-only')
  headers.set(name.toLowerCase(), policy)
  headers.set('x-nonce', nonce)
  const res = NextResponse.next({ request: { headers } })
  res.headers.set(name, policy)
  return res
}

// Pages only: not API answers (JSON), Next's build files, or static files with an extension other than .html.
export const config = {
  matcher: [
    '/((?!_next/|api/|.*\\.(?:css|js|mjs|map|json|txt|xml|webmanifest|png|jpe?g|webp|gif|avif|svg|ico|woff2?|ttf|otf|mp4|webm)$).*)',
  ],
}
