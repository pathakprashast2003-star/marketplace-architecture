// The Content-Security-Policy for every page (static front-end pages and the Next-rendered /hire pages and
// 404). Built per request by src/middleware.ts: a fresh nonce lets Next's own inline scripts run; the
// sha256 hashes (from scripts/sync-frontend.mjs -> .csp-hashes.json -> next.config.mjs env) let the static
// pages' inline <script> blocks run. Nothing else inline runs: no inline event handlers (onclick=...), no
// javascript: links, no eval (except under `next dev`, which needs it).

export type CspOptions = {
  nonce?: string
  scriptHashes?: string[]
  /** Extra image/connect origin, e.g. a custom Supabase domain (https://db.example.com). */
  supabaseOrigin?: string | null
  dev?: boolean
}

const HASH = /^'sha256-[A-Za-z0-9+/]{43}='$/
const NONCE = /^[A-Za-z0-9+/=_-]{16,128}$/

export function buildCsp(o: CspOptions = {}): string {
  const hashes = (o.scriptHashes ?? []).filter((h) => HASH.test(h))
  const nonce = o.nonce && NONCE.test(o.nonce) ? [`'nonce-${o.nonce}'`] : []
  const supa = o.supabaseOrigin && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o.supabaseOrigin) && !/\.supabase\.co(:\d+)?$/i.test(o.supabaseOrigin)
    ? [o.supabaseOrigin]
    : []
  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", 'https://challenges.cloudflare.com', ...nonce, ...hashes, ...(o.dev ? ["'unsafe-eval'"] : [])]],
    ['style-src', ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com']],
    ['font-src', ["'self'", 'https://fonts.gstatic.com', 'data:']],
    ['img-src', ["'self'", 'data:', 'blob:', 'https://*.supabase.co', ...supa]],
    // signed upload PUTs go straight to Supabase Storage; `next dev` reloads over a websocket
    ['connect-src', ["'self'", 'https://*.supabase.co', ...supa, ...(o.dev ? ['ws:'] : [])]],
    ['frame-src', ['https://challenges.cloudflare.com']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['form-action', ["'self'"]],
  ]
  return directives.map(([k, v]) => `${k} ${v.join(' ')}`).join('; ')
}

/** Report-Only while any inline event handler is left in the synced pages (they would break), else enforced. */
export function cspHeaderName(reportOnly: boolean): 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only' {
  return reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy'
}
