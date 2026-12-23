import './setup-env'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http'
import * as s from '@/lib/schemas'

// Edge cases: input boundaries on every schema, outside services failing, admin second factor.
const state = vi.hoisted(() => (process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret-x', {
  user: { id: '11111111-1111-4111-8111-111111111111', email: 'c@example.com' } as { id: string; email?: string } | null,
  creator: null as Record<string, unknown> | null,
  stripe: {} as Record<string, unknown>,
  rpc: vi.fn(),
  getUser: vi.fn(),
  getClaims: vi.fn(),
  role: 'admin' as string | null,
}))

vi.mock('@/lib/auth', async (orig) => {
  const real = (await orig()) as Record<string, unknown>
  return {
    ...real,
    requireUser: async () => {
      if (!state.user) throw new HttpError(401, 'unauthenticated')
      return state.user
    },
  }
})
vi.mock('@/lib/db', async (orig) => {
  const real = (await orig()) as Record<string, unknown>
  const chain = (table: string) => {
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) q[m] = () => q
    q.maybeSingle = async () =>
      table === 'user_roles' ? { data: state.role ? { role: state.role } : null, error: null } : { data: state.creator, error: null }
    return q
  }
  return { ...real, rpc: (...a: unknown[]) => state.rpc(...a), adminClient: () => ({ from: chain }) }
})
vi.mock('@/lib/guards', async (orig) => {
  const real = (await orig()) as Record<string, unknown>
  return { ...real, rateLimit: async () => {}, rateLimitIp: async () => 'iphash' }
})
vi.mock('@/lib/stripe', () => ({ stripe: () => state.stripe, billingDeps: () => ({}) }))
vi.mock('@/lib/supabase-server', () => ({
  serverClient: async () => ({ auth: { getUser: state.getUser, getClaims: state.getClaims } }),
}))

const BASE = 'https://nexus.test'
const post = (p: string, body: unknown = {}) =>
  new NextRequest(`${BASE}${p}`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const timeout = () => new Stripe.errors.StripeConnectionError({ message: 'Request was retried 2 times. Timed out.' })

beforeEach(() => {
  state.user = { id: '11111111-1111-4111-8111-111111111111', email: 'c@example.com' }
  state.creator = null
  state.stripe = {}
  state.rpc.mockReset().mockResolvedValue(null)
  state.role = 'admin'
})

describe('Stripe down: checkout and portal answer a clean, retryable error and write nothing', () => {
  it('checkout: Stripe times out creating the page', async () => {
    state.creator = {
      id: 'c1', status: 'approved', hidden_reason: null, canceled_reason: null,
      creator_billing: { stripe_customer_id: 'cus_1', trial_ends_at: null, had_trial: false, trial_abuse: false },
    }
    const create = vi.fn().mockRejectedValue(timeout())
    state.stripe = {
      subscriptions: { list: async () => ({ data: [] }) },
      checkout: { sessions: { list: async () => ({ data: [] }), expire: vi.fn(), create } },
    }
    const { POST } = await import('@/app/api/billing/checkout/route')
    const res = await POST(post('/api/billing/checkout'), {} as never)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'billing_unavailable' })
    expect(res.headers.get('retry-after')).toBeTruthy()
    expect(state.rpc).not.toHaveBeenCalled() // no customer id written, nothing half-done
  })

  it('checkout: Stripe times out creating the customer', async () => {
    state.creator = {
      id: 'c1', status: 'approved', hidden_reason: null, canceled_reason: null,
      creator_billing: { stripe_customer_id: null, trial_ends_at: null, had_trial: false, trial_abuse: false },
    }
    state.stripe = { customers: { create: vi.fn().mockRejectedValue(timeout()) } }
    const { POST } = await import('@/app/api/billing/checkout/route')
    const res = await POST(post('/api/billing/checkout'), {} as never)
    expect(res.status).toBe(502)
    expect(state.rpc).not.toHaveBeenCalledWith('set_stripe_customer', expect.anything())
  })

  it('checkout while past_due, or for a client: refused before Stripe is asked', async () => {
    const list = vi.fn()
    state.stripe = { subscriptions: { list } }
    state.creator = { id: 'c1', status: 'past_due', creator_billing: { stripe_customer_id: 'cus_1' } }
    const { POST } = await import('@/app/api/billing/checkout/route')
    expect((await POST(post('/api/billing/checkout'), {} as never)).status).toBe(409)
    state.creator = { id: 'c1', status: 'hidden', hidden_reason: 'admin', creator_billing: { stripe_customer_id: 'cus_1' } }
    expect(await (await POST(post('/api/billing/checkout'), {} as never)).json()).toEqual({ error: 'invalid_state' })
    state.creator = null
    expect((await POST(post('/api/billing/checkout'), {} as never)).status).toBe(403)
    expect(list).not.toHaveBeenCalled()
  })

  it('coming back after cancelling: a new checkout has no free trial, whatever days were left', async () => {
    const create = vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/x' })
    state.stripe = {
      subscriptions: { list: async () => ({ data: [{ id: 'sub_old', status: 'canceled' }] }) },
      checkout: { sessions: { list: async () => ({ data: [] }), expire: vi.fn(), create } },
    }
    const future = new Date(Date.now() + 60 * 86_400_000).toISOString()
    const { POST } = await import('@/app/api/billing/checkout/route')
    state.creator = {
      id: 'c1', status: 'canceled', hidden_reason: null, canceled_reason: 'subscription_ended',
      creator_billing: { stripe_customer_id: 'cus_1', trial_ends_at: future, had_trial: true, trial_abuse: false },
    }
    expect((await POST(post('/api/billing/checkout'), {} as never)).status).toBe(200)
    expect(create.mock.calls[0]![0].subscription_data.trial_end).toBeUndefined()
    // same card seen on another account (trial_abuse): no trial either
    state.creator = { ...state.creator, status: 'approved', canceled_reason: null, creator_billing: { stripe_customer_id: 'cus_1', trial_ends_at: future, had_trial: false, trial_abuse: true } }
    await POST(post('/api/billing/checkout'), {} as never)
    expect(create.mock.calls[1]![0].subscription_data.trial_end).toBeUndefined()
    // first time, plenty of days left: the trial ends when the free days end
    state.creator = { ...state.creator, creator_billing: { stripe_customer_id: 'cus_1', trial_ends_at: future, had_trial: false, trial_abuse: false } }
    await POST(post('/api/billing/checkout'), {} as never)
    expect(create.mock.calls[2]![0].subscription_data.trial_end).toBe(Math.floor(Date.parse(future) / 1000))
  })

  it('trial end boundary: exactly 49 hours left gets no trial; one second more does', async () => {
    const { trialEndFor } = await import('@/lib/billing')
    const now = new Date('2027-01-01T00:00:00Z')
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString()
    expect(trialEndFor(at(49 * 3600 * 1000), now)).toBeUndefined()
    expect(trialEndFor(at(49 * 3600 * 1000 + 1000), now)).toBe(Math.floor((now.getTime() + 49 * 3600 * 1000 + 1000) / 1000))
  })

  it('portal: Stripe times out', async () => {
    state.creator = { id: 'c1', creator_billing: { stripe_customer_id: 'cus_1' } }
    state.stripe = { billingPortal: { sessions: { create: vi.fn().mockRejectedValue(timeout()) } } }
    const { POST } = await import('@/app/api/billing/portal/route')
    const res = await POST(post('/api/billing/portal'), {} as never)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'billing_unavailable' })
  })

  it('a Stripe error that is our own mistake (bad request) stays a reported 500', async () => {
    state.creator = { id: 'c1', creator_billing: { stripe_customer_id: 'cus_1' } }
    state.stripe = { billingPortal: { sessions: { create: vi.fn().mockRejectedValue(new Stripe.errors.StripeInvalidRequestError({ message: 'No such customer' })) } } }
    const { POST } = await import('@/app/api/billing/portal/route')
    const res = await POST(post('/api/billing/portal'), {} as never)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server_error' })
  })
})

describe('Turnstile cannot be reached', () => {
  it('a timeout or an HTML error page is a 503 bot_check_unavailable, never a pass', async () => {
    const { verifyTurnstile } = await import('@/lib/guards')
    const real = globalThis.fetch
    const req = new NextRequest(`${BASE}/x`)
    try {
      globalThis.fetch = (async () => { throw new DOMException('timed out', 'TimeoutError') }) as typeof fetch
      await expect(verifyTurnstile('tok', req)).rejects.toMatchObject({ status: 503, code: 'bot_check_unavailable' })
      globalThis.fetch = (async () => new Response('<html>502</html>', { status: 502 })) as typeof fetch
      await expect(verifyTurnstile('tok', req)).rejects.toMatchObject({ status: 503, code: 'bot_check_unavailable' })
      globalThis.fetch = (async () => new Response(JSON.stringify({ success: false }))) as typeof fetch
      await expect(verifyTurnstile('tok', req)).rejects.toMatchObject({ status: 400, code: 'bot_check_failed' })
      await expect(verifyTurnstile(undefined, req)).rejects.toMatchObject({ status: 400, code: 'bot_check_failed' })
      await expect(verifyTurnstile('x'.repeat(2049), req)).rejects.toMatchObject({ status: 400, code: 'bot_check_failed' })
    } finally {
      globalThis.fetch = real
    }
  })
})

describe('admin routes need the admin role AND the second factor', () => {
  const asAdmin = (aal: string, role: string | null, sub?: string) => {
    state.getUser.mockResolvedValue({ data: { user: { id: 'a1' } }, error: null })
    state.getClaims.mockResolvedValue({ data: { claims: { sub: sub ?? 'a1', aal } }, error: null })
    state.role = role
  }
  it('aal1 admin: 403 mfa_required; aal2 non-admin: 403 forbidden; a token for someone else: 401', async () => {
    const { requireAdmin } = await import('@/lib/auth')
    asAdmin('aal1', 'admin')
    await expect(requireAdmin()).rejects.toMatchObject({ status: 403, code: 'mfa_required' })
    asAdmin('aal2', 'client')
    await expect(requireAdmin()).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    asAdmin('aal2', null)
    await expect(requireAdmin()).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    asAdmin('aal2', 'admin', 'someone-else')
    await expect(requireAdmin()).rejects.toMatchObject({ status: 401 })
    asAdmin('aal2', 'admin')
    await expect(requireAdmin()).resolves.toMatchObject({ id: 'a1' })
  })
  it('a deleted user (auth server says no user) is 401', async () => {
    const { requireAdmin } = await import('@/lib/auth')
    state.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'User from sub claim in JWT does not exist' } })
    await expect(requireAdmin()).rejects.toMatchObject({ status: 401 })
  })
})

describe('input boundaries', () => {
  const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(schema.safeParse(v).success).toBe(true)
  const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(schema.safeParse(v).success).toBe(false)
  const app = { display_name: 'Ab', category: 'film', city: 'Austin', portfolio_url: 'https://example.com/x' }
  const inq = { creator_id: '11111111-1111-4111-8111-111111111111', name: 'Sam', message: 'x'.repeat(20) }
  const ZW = ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF', '\u202E', '\u00AD', '\u3164', '\u2800']

  it('names: empty, spaces, invisible-only are refused; max and max+1; emoji and RTL names are fine', () => {
    for (const n of ['', '  ', '\u00A0\u00A0', ZW.join(''), '\u200B\u200B', 'A\u200B'.slice(1) + '\u200B']) bad(s.application, { ...app, display_name: n })
    ok(s.application, { ...app, display_name: 'a'.repeat(80) })
    bad(s.application, { ...app, display_name: 'a'.repeat(81) })
    ok(s.application, { ...app, display_name: '😀'.repeat(40) })
    ok(s.application, { ...app, display_name: 'مريم الحسن' })
    ok(s.application, { ...app, display_name: 'Zoë 🎬' })
    ok(s.application, { ...app, display_name: '\u200BAb' }) // a visible name with a stray zero-width char is still a name
    bad(s.profileComplete, { display_name: '\u200B', date_of_birth: '2000-01-01' })
    bad(s.inquiryCreate, { ...inq, name: '\u3164' })
  })

  it('messages, reasons and claims must have something visible in them', () => {
    bad(s.messageCreate, { body: '\u200B' })
    bad(s.messageCreate, { body: ' \n\t ' })
    ok(s.messageCreate, { body: '👍' })
    ok(s.messageCreate, { body: 'x'.repeat(4000) })
    bad(s.messageCreate, { body: 'x'.repeat(4001) })
    bad(s.inquiryCreate, { ...inq, message: '\u200B'.repeat(25) })
    bad(s.adminApplication, { action: 'reject', reason: '\u200B\u200B\u200B' })
    bad(s.reportCreate, { target_type: 'creator', target_id: inq.creator_id, reason: '\u2800'.repeat(10) })
    bad(s.claimAdd, { claim: '\uFEFF\uFEFF' })
  })

  it('tags: exactly 15 ok, 16 refused; case duplicates pass to the database (which keeps the first)', () => {
    const t = (n: number) => Array.from({ length: n }, (_, i) => `Tag ${i}`)
    ok(s.creatorPatch, { tags: t(15) })
    bad(s.creatorPatch, { tags: t(16) })
    ok(s.creatorPatch, { tags: ['Sony A7', 'sony a7'] })
    expect(s.creatorPatch.parse({ tags: ['  Sony\t A7  '] }).tags).toEqual(['Sony A7'])
    for (const x of ['a', 'x'.repeat(41), '-lead', '📷 cam', 'a\u200Bb', '<b>', 'tab\u0000']) bad(s.creatorPatch, { tags: [x] })
    ok(s.creatorPatch, { tags: ['x'.repeat(40)] })
  })

  it('links: IDN becomes punycode, upper-case scheme and default ports are fine; other ports, credentials, javascript: and over-long are refused', () => {
    expect(s.application.parse({ ...app, portfolio_url: 'https://bücher.de/x' }).portfolio_url).toBe('https://xn--bcher-kva.de/x')
    expect(s.application.parse({ ...app, portfolio_url: 'HTTPS://EXAMPLE.COM/A' }).portfolio_url).toBe('https://example.com/A')
    expect(s.application.parse({ ...app, portfolio_url: 'https://example.com:443/x' }).portfolio_url).toBe('https://example.com/x')
    ok(s.application, { ...app, portfolio_url: 'https://example.com/@me' })
    for (const u of ['https://example.com:8080/x', 'https://u:p@example.com/x', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/x',
      'https://', 'https://example.com/' + 'a'.repeat(500), 'https://exa mple.com/x']) bad(s.application, { ...app, portfolio_url: u })
    expect(s.creatorPatch.parse({ instagram_url: 'https://INSTAGRAM.com/me' }).instagram_url).toBe('https://instagram.com/me')
    for (const u of ['https://instagram.com./me', 'https://instagram.com/', 'http://instagram.com/me', 'https://evilinstagram.com/me',
      'https://instagram.com.evil.com/me']) bad(s.creatorPatch, { instagram_url: u })
    expect(s.creatorPatch.parse({ website_url: "https://example.com/it's" }).website_url).toBe('https://example.com/it%27s')
  })

  it('prices: 0 ok; negative, fractional, too big and strings refused', () => {
    ok(s.service, { title: 'Ab', price_cents: 0 })
    ok(s.service, { title: 'Ab', price_cents: 100_000_000 })
    for (const p of [-1, 1.5, 100_000_001, 2 ** 31, '100', Number.NaN, Number.POSITIVE_INFINITY]) bad(s.service, { title: 'Ab', price_cents: p })
    bad(s.inquiryCreate, { ...inq, people: 0 })
    bad(s.inquiryCreate, { ...inq, people: 2.5 })
    ok(s.inquiryCreate, { ...inq, people: 10_000 })
    bad(s.inquiryCreate, { ...inq, people: 10_001 })
  })

  it('dates: real calendar days only; an event date in the past or absurdly far ahead is refused', () => {
    ok(s.profileComplete, { display_name: 'A', date_of_birth: '2000-02-29' })
    bad(s.profileComplete, { display_name: 'A', date_of_birth: '2001-02-29' })
    bad(s.profileComplete, { display_name: 'A', date_of_birth: '2000-13-01' })
    bad(s.profileComplete, { display_name: 'A', date_of_birth: '01/02/2000' })
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    const day = 86_400_000
    ok(s.inquiryCreate, { ...inq, event_date: iso(new Date()) })
    ok(s.inquiryCreate, { ...inq, event_date: iso(new Date(Date.now() - day)) }) // still today somewhere west of UTC
    ok(s.inquiryCreate, { ...inq, event_date: iso(new Date(Date.now() + 3 * 365 * day)) })
    bad(s.inquiryCreate, { ...inq, event_date: iso(new Date(Date.now() - 3 * day)) })
    bad(s.inquiryCreate, { ...inq, event_date: '1900-01-01' })
    bad(s.inquiryCreate, { ...inq, event_date: '9999-12-31' })
    ok(s.inquiryCreate, { ...inq, event_date: null })
  })

  it('a blank optional profile text means "none" (null), so saving it unchanged is not a change for review', () => {
    expect(s.creatorPatch.parse({ headline: '', about: '  ', region: '', country: '', contact_phone: '' })).toEqual({
      headline: null, about: null, region: null, country: null, contact_phone: null,
    })
    expect(s.creatorPatch.parse({ headline: ' Films ' }).headline).toBe('Films')
  })

  it('upload-url: 0 bytes and over 8 MB refused; exactly 8 MB fine; only the three image types', () => {
    ok(s.uploadUrlRequest, { content_type: 'image/jpeg', size: 8 * 1024 * 1024 })
    bad(s.uploadUrlRequest, { content_type: 'image/jpeg', size: 8 * 1024 * 1024 + 1 })
    bad(s.uploadUrlRequest, { content_type: 'image/jpeg', size: 0 })
    for (const t of ['image/heic', 'image/gif', 'application/pdf', 'image/svg+xml', 'IMAGE/JPEG']) bad(s.uploadUrlRequest, { content_type: t, size: 10 })
  })
})
