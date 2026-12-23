import './setup-env'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'
import { buildCsp, cspHeaderName } from '@/lib/csp'

// Content-Security-Policy, the host-alias redirect (next.config.mjs) and scripts/sync-frontend.mjs.
const ROOT = path.resolve(__dirname, '../..')
// Plain-JS modules: imported by path so TypeScript does not need types for them.
const load = (rel: string) => import(/* @vite-ignore */ path.join(ROOT, rel)) as Promise<Record<string, any>> // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`

describe('buildCsp', () => {
  it('has every directive the site needs and nothing loose', () => {
    const h = sha('console.log(1)')
    const p = buildCsp({ nonce: 'abcdefghijklmnop1234', scriptHashes: [h, "'unsafe-inline'", 'https://evil.com'] })
    const d = Object.fromEntries(p.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]))
    expect(d['default-src']).toEqual(["'self'"])
    expect(d['script-src']).toEqual(["'self'", 'https://challenges.cloudflare.com', "'nonce-abcdefghijklmnop1234'", h]) // junk "hashes" dropped
    expect(d['style-src']).toEqual(["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'])
    expect(d['font-src']).toEqual(["'self'", 'https://fonts.gstatic.com', 'data:'])
    expect(d['img-src']).toEqual(["'self'", 'data:', 'blob:', 'https://*.supabase.co'])
    expect(d['connect-src']).toEqual(["'self'", 'https://*.supabase.co'])
    expect(d['frame-src']).toEqual(['https://challenges.cloudflare.com'])
    expect(d['object-src']).toEqual(["'none'"])
    expect(d['base-uri']).toEqual(["'none'"])
    expect(d['frame-ancestors']).toEqual(["'none'"])
    expect(d['form-action']).toEqual(["'self'"])
    expect(p).not.toContain('unsafe-eval')
    expect(p).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  })

  it('dev adds eval + websocket only; a custom Supabase domain is allowed for images and uploads; bad nonces are dropped', () => {
    expect(buildCsp({ dev: true })).toMatch(/script-src [^;]*'unsafe-eval'/)
    expect(buildCsp({ dev: true })).toMatch(/connect-src [^;]*ws:/)
    const c = buildCsp({ supabaseOrigin: 'https://db.usekinlo.com' })
    expect(c).toMatch(/img-src [^;]*https:\/\/db\.usekinlo\.com/)
    expect(c).toMatch(/connect-src [^;]*https:\/\/db\.usekinlo\.com/)
    expect(buildCsp({ supabaseOrigin: "https://x.com; script-src 'unsafe-inline'" })).not.toContain('x.com')
    expect(buildCsp({ nonce: "x'; script-src *" })).not.toContain('nonce')
    expect(cspHeaderName(true)).toBe('Content-Security-Policy-Report-Only')
    expect(cspHeaderName(false)).toBe('Content-Security-Policy')
  })
})

describe('middleware', () => {
  it('sets the policy with a fresh nonce on the response and on the request (for Next)', async () => {
    vi.stubEnv('KINLO_CSP_SCRIPT_HASHES', sha('a()'))
    vi.stubEnv('KINLO_CSP_REPORT_ONLY', '0')
    vi.stubEnv('NODE_ENV', 'production')
    const { middleware, config } = await import('@/middleware')
    const res = middleware(new NextRequest('https://nexus.test/explore', { headers: { 'content-security-policy': "script-src *" } }))
    const p = res.headers.get('content-security-policy')!
    expect(p).toContain(sha('a()'))
    const nonce = /'nonce-([^']+)'/.exec(p)![1]
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(p) // forwarded to the render, caller's value replaced
    expect(res.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
    const p2 = middleware(new NextRequest('https://nexus.test/explore')).headers.get('content-security-policy')!
    expect(/'nonce-([^']+)'/.exec(p2)![1]).not.toBe(nonce)
    vi.stubEnv('KINLO_CSP_REPORT_ONLY', '1')
    const ro = middleware(new NextRequest('https://nexus.test/'))
    expect(ro.headers.get('content-security-policy')).toBeNull()
    expect(ro.headers.get('content-security-policy-report-only')).toContain("default-src 'self'")
    // `next dev`: report only (and eval allowed for its tooling)
    vi.stubEnv('KINLO_CSP_REPORT_ONLY', '0')
    vi.stubEnv('NODE_ENV', 'development')
    const dev = middleware(new NextRequest('https://nexus.test/'))
    expect(dev.headers.get('content-security-policy')).toBeNull()
    expect(dev.headers.get('content-security-policy-report-only')).toContain("'unsafe-eval'")
    vi.unstubAllEnvs()

    // pages only (Next matches the pattern against the path)
    const { getPathMatch } = await import('next/dist/shared/lib/router/utils/path-match')
    const m = getPathMatch(config.matcher[0]!)
    const re = { test: (p: string) => m(p) !== false }
    for (const p of ['/', '/explore', '/seller/dashboard', '/seller/dashboard.html', '/hire/videography/austin-tx', '/c/maya', '/nope']) {
      expect(re.test(p), p).toBe(true)
    }
    for (const p of ['/api/me', '/_next/static/x.js', '/js/kinlo-app.js', '/css/app.css', '/assets/card/a.webp', '/sitemap.xml', '/robots.txt', '/favicon.ico']) {
      expect(re.test(p), p).toBe(false)
    }
  })
})

describe('next.config.mjs', () => {
  it('reads the hashes; report-only while any inline handler is left or nothing was synced', async () => {
    const { loadCspInputs } = await load('next.config.mjs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-'))
    const f = path.join(dir, 'h.json')
    fs.writeFileSync(f, JSON.stringify({ scriptHashes: ["'sha256-x'"], inlineHandlers: [] }))
    expect(loadCspInputs(f)).toEqual({ scriptHashes: ["'sha256-x'"], reportOnly: false, found: true })
    fs.writeFileSync(f, JSON.stringify({ scriptHashes: [], inlineHandlers: [{ file: 'a.html', line: 3, attr: 'onclick' }] }))
    expect(loadCspInputs(f).reportOnly).toBe(true)
    expect(loadCspInputs(path.join(dir, 'missing.json'))).toEqual({ scriptHashes: [], reportOnly: true, found: false })
    fs.rmSync(dir, { recursive: true })
  })

  it('host aliases go to APP_URL with path and query; app host, allowed origins, localhost, webhooks and cron do not', async () => {
    const { hostRedirects } = await load('next.config.mjs')
    const { getPathMatch } = await import('next/dist/shared/lib/router/utils/path-match')
    const { matchHas } = await import('next/dist/shared/lib/router/utils/prepare-destination')
    const [r] = hostRedirects({ APP_URL: 'https://usekinlo.com', ALLOWED_ORIGINS: 'https://landing.usekinlo.net' })
    expect(r.destination).toBe('https://usekinlo.com/:path')
    expect(r.permanent).toBe(true)
    const match = getPathMatch(r.source, { removeUnnamedParams: true })
    const redirected = (host: string, p: string) => {
      const params = match(p)
      if (!params) return false
      return matchHas({ headers: { host } } as never, {}, [], r.missing) !== false
    }
    expect(redirected('www.usekinlo.com', '/explore')).toBe(true)
    expect(redirected('kinlo.vercel.app', '/')).toBe(true)
    expect(redirected('kinlo.vercel.app', '/api/creators')).toBe(true)
    expect(match('/seller/dashboard')).toEqual({ path: 'seller/dashboard' })
    expect(redirected('usekinlo.com', '/explore')).toBe(false)
    expect(redirected('UseKinlo.com:443', '/explore')).toBe(false)
    expect(redirected('landing.usekinlo.net', '/explore')).toBe(false)
    expect(redirected('localhost:3108', '/explore')).toBe(false)
    expect(redirected('kinlo.vercel.app', '/api/stripe/webhook')).toBe(false)
    expect(redirected('kinlo.vercel.app', '/api/cron/outbox')).toBe(false)
    expect(redirected('usekinlo.com.evil.io', '/')).toBe(true)
    expect(hostRedirects({ APP_URL: 'http://localhost:3000' })).toEqual([])
    expect(hostRedirects({ APP_URL: 'https://usekinlo.com', VERCEL_ENV: 'preview' })).toEqual([])
    expect(hostRedirects({})).toEqual([])
  })
})

describe('sync-frontend.mjs', () => {
  it('only copies paths inside the repo with no hidden segment; asset refs stay under assets/', async () => {
    const { cleanRel, cleanAssetRel } = await load('scripts/sync-frontend.mjs')
    expect(cleanRel('js/app.js')).toBe('js/app.js')
    expect(cleanRel('js/./app.js')).toBe('js/app.js')
    for (const bad of ['../x', 'assets/../../x', '.env', 'js/.env', 'assets/.git/config', '/etc/passwd', 'C:/x', '']) {
      expect(cleanRel(bad), bad).toBeNull()
    }
    expect(cleanAssetRel('assets/card/a.webp')).toBe('assets/card/a.webp')
    for (const bad of ['assets/../.env', 'assets/../index-v2.html', 'assets/../nexus-backend/.env.local', 'assets/.hidden/x.png', 'js/x.js']) {
      expect(cleanAssetRel(bad), bad).toBeNull()
    }
  })

  it('hashes inline scripts exactly as the browser does, skips src= and JSON-LD', async () => {
    const { inlineScriptHashes } = await load('scripts/sync-frontend.mjs')
    const html = `<script>a()</script><script src="/x.js"></script><script type="application/ld+json">{"a":1}</script>` +
      `<script type="module">b()\r\n</script><SCRIPT defer>\nc()\n</SCRIPT >`
    expect(inlineScriptHashes(html)).toEqual([sha('a()'), sha('b()\n'), sha('\nc()\n')])
  })

  it('finds inline handlers and javascript: links', async () => {
    const { findInlineHandlers } = await load('scripts/sync-frontend.mjs')
    const html = `<p>\n<button class="x" onclick="go()">x</button>\n<img src=a.png onerror='x()'><a href="javascript:void(0)">y</a><div data-onclick="no">`
    expect(findInlineHandlers(html)).toEqual([
      { line: 2, attr: 'onclick' },
      { line: 3, attr: 'onerror' },
      { line: 3, attr: 'href=javascript:' },
    ])
    expect(findInlineHandlers('el.onclick = function () {}; x.onload=go')).toEqual([])
  })

  it('puts the site key into the meta tag whatever the attribute order', async () => {
    const { withSiteKey } = await load('scripts/sync-frontend.mjs')
    const a = '<meta name="turnstile-sitekey" content="1x00000000000000000000BB">'
    const b = "<meta content='1x00000000000000000000BB' name='turnstile-sitekey' />"
    expect(withSiteKey(`${a}\n${b}`, '0x4AAAAAAAreal')).toBe(
      '<meta name="turnstile-sitekey" content="0x4AAAAAAAreal">\n<meta name="turnstile-sitekey" content="0x4AAAAAAAreal">',
    )
    expect(withSiteKey(a, '')).toBe(a)
    expect(withSiteKey('<meta name="description" content="x">', 'k')).toBe('<meta name="description" content="x">')
  })

  it('a production build fails without a real site key (and before copying anything)', () => {
    const run = (env: Record<string, string | undefined>) => {
      const e: Record<string, string | undefined> = { ...process.env, TURNSTILE_SITE_KEY: '', NEXT_PUBLIC_TURNSTILE_SITE_KEY: '', NODE_ENV: '', VERCEL_ENV: '', ...env }
      return spawnSync(process.execPath, [path.join(ROOT, 'scripts/sync-frontend.mjs')], { env: e as NodeJS.ProcessEnv, encoding: 'utf8' })
    }
    for (const env of [
      { NODE_ENV: 'production' },
      { VERCEL_ENV: 'production' },
      { NODE_ENV: 'production', TURNSTILE_SITE_KEY: '1x00000000000000000000BB' },
      { VERCEL_ENV: 'production', NEXT_PUBLIC_TURNSTILE_SITE_KEY: '3x00000000000000000000FF' },
      { TURNSTILE_SITE_KEY: 'bad key "><script>' },
    ]) {
      const r = run(env)
      expect(r.status, JSON.stringify(env)).toBe(1)
      expect(r.stderr).toMatch(/TURNSTILE_SITE_KEY/)
      expect(r.stdout).not.toContain('copied')
    }
  })
})
