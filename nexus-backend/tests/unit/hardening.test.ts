import './setup-env'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http'

// Phase 5 hardening: MFA (admins only + "app added" email), Google sign-in errors, signup intent,
// founding total, unsubscribe JSON, /api/me fields, session cookie options.
const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111', email: 'ty@example.com', email_confirmed_at: '2026-01-01' } as
    | { id: string; email?: string; email_confirmed_at?: string }
    | null,
  admin: true,
  rpc: vi.fn(),
  rateLimit: vi.fn(),
  rateLimitIp: vi.fn(),
  verifyOtp: vi.fn(),
  oauth: vi.fn(),
  exchange: vi.fn(),
  upsert: vi.fn(),
  selects: [] as Array<[string, string]>,
  mfa: { listFactors: vi.fn(), enroll: vi.fn(), unenroll: vi.fn(), challengeAndVerify: vi.fn() },
  cookieWrites: [] as Array<{ name: string; value: string; options: Record<string, unknown> }>,
  createServerClientArgs: null as unknown,
}))

vi.mock('@/lib/auth', () => ({
  requireUser: async () => {
    if (!state.user) throw new HttpError(401, 'unauthenticated')
    return state.user
  },
  isAdminRole: async () => state.admin,
}))
const chain = (table: string, result: unknown) => {
  const q: Record<string, unknown> = {}
  q.select = (cols: string) => {
    state.selects.push([table, cols])
    return q
  }
  for (const m of ['eq', 'in', 'order', 'limit']) q[m] = () => q
  q.maybeSingle = async () => result
  q.upsert = (...a: unknown[]) => state.upsert(...a)
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res)
  return q
}
vi.mock('@/lib/db', () => ({
  rpc: (...a: unknown[]) => state.rpc(...a),
  adminClient: () => ({ from: (t: string) => chain(t, { data: [], error: null }) }),
}))
vi.mock('@/lib/guards', () => ({
  rateLimit: (...a: unknown[]) => state.rateLimit(...a),
  rateLimitIp: (...a: unknown[]) => state.rateLimitIp(...a),
  verifyTurnstile: async () => {},
}))
vi.mock('@/lib/supabase-server', async (orig) => {
  const real = (await orig()) as Record<string, unknown>
  return {
    sessionCookieOptions: real.sessionCookieOptions,
    serverClient: async () => ({
      from: (t: string) => chain(t, { data: t === 'consents' ? [] : null, error: null }),
      auth: {
        mfa: state.mfa,
        verifyOtp: (...a: unknown[]) => state.verifyOtp(...a),
        signInWithOAuth: (...a: unknown[]) => state.oauth(...a),
        exchangeCodeForSession: (...a: unknown[]) => state.exchange(...a),
      },
    }),
  }
})

const BASE = 'https://nexus.test'
const get = (p: string, headers: Record<string, string> = {}) => new NextRequest(`${BASE}${p}`, { method: 'GET', headers })
const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${BASE}${p}`, {
    method: 'POST',
    headers: { origin: BASE, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const FACTOR = '44444444-4444-4444-8444-444444444444'

beforeEach(() => {
  state.user = { id: '11111111-1111-4111-8111-111111111111', email: 'ty@example.com', email_confirmed_at: '2026-01-01' }
  state.admin = true
  state.rpc.mockReset().mockResolvedValue(null)
  state.rateLimit.mockReset().mockResolvedValue(undefined)
  state.rateLimitIp.mockReset().mockResolvedValue('iphash')
  state.verifyOtp.mockReset()
  state.oauth.mockReset()
  state.exchange.mockReset()
  state.upsert.mockReset().mockResolvedValue({ error: null })
  state.selects = []
  for (const f of Object.values(state.mfa)) f.mockReset()
})

const enqueued = () => state.rpc.mock.calls.filter((c) => c[0] === 'enqueue_email')

describe('MFA enrolment is for admins only', () => {
  it('enrol: non-admins get 403 and Supabase is never asked', async () => {
    const { POST } = await import('@/app/api/auth/mfa/enroll/route')
    state.admin = false
    const res = await POST(post('/api/auth/mfa/enroll', undefined), {})
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(state.mfa.listFactors).not.toHaveBeenCalled()
    expect(state.mfa.enroll).not.toHaveBeenCalled()
  })

  it('enrol: an admin gets the QR code', async () => {
    const { POST } = await import('@/app/api/auth/mfa/enroll/route')
    state.mfa.listFactors.mockResolvedValue({ data: { all: [] }, error: null })
    state.mfa.enroll.mockResolvedValue({ data: { id: FACTOR, totp: { qr_code: 'data:image/png;base64,x', secret: 'S', uri: 'otpauth://x' } }, error: null })
    const res = await POST(post('/api/auth/mfa/enroll', undefined), {})
    expect(res.status).toBe(200)
    expect((await res.json()).factor_id).toBe(FACTOR)
  })

  it('verify of a NEW app: admin only, and the account is emailed once per factor', async () => {
    const { POST } = await import('@/app/api/auth/mfa/verify/route')
    state.mfa.listFactors.mockResolvedValue({ data: { all: [{ id: FACTOR, factor_type: 'totp', status: 'unverified' }] }, error: null })
    state.mfa.challengeAndVerify.mockResolvedValue({ data: { access_token: 'x' }, error: null })
    const ok = await POST(post('/api/auth/mfa/verify', { factor_id: FACTOR, code: '123456' }), {})
    expect(await ok.json()).toEqual({ ok: true, level: 'aal2' })
    expect(enqueued()).toEqual([
      ['enqueue_email', { p_to: 'ty@example.com', p_template: 'mfa_added', p_payload: { at: expect.any(String) }, p_stream: 'account', p_dedupe: `mfa_added:${FACTOR}` }],
    ])

    // a non-admin cannot finish adding an app
    state.rpc.mockClear()
    state.mfa.challengeAndVerify.mockClear()
    state.admin = false
    const no = await POST(post('/api/auth/mfa/verify', { factor_id: FACTOR, code: '123456' }), {})
    expect(no.status).toBe(403)
    expect(state.mfa.challengeAndVerify).not.toHaveBeenCalled()
    expect(enqueued()).toEqual([])
  })

  it('verify of an existing app (step-up): no email; a wrong code: no email; an unknown factor: 400', async () => {
    const { POST } = await import('@/app/api/auth/mfa/verify/route')
    state.mfa.listFactors.mockResolvedValue({ data: { all: [{ id: FACTOR, factor_type: 'totp', status: 'verified' }] }, error: null })
    state.mfa.challengeAndVerify.mockResolvedValueOnce({ data: { access_token: 'x' }, error: null })
    expect((await POST(post('/api/auth/mfa/verify', { factor_id: FACTOR, code: '123456' }), {})).status).toBe(200)
    state.mfa.listFactors.mockResolvedValue({ data: { all: [{ id: FACTOR, factor_type: 'totp', status: 'unverified' }] }, error: null })
    state.mfa.challengeAndVerify.mockResolvedValueOnce({ data: null, error: { message: 'bad code' } })
    expect((await POST(post('/api/auth/mfa/verify', { factor_id: FACTOR, code: '000000' }), {})).status).toBe(400)
    const other = await POST(post('/api/auth/mfa/verify', { factor_id: '55555555-5555-4555-8555-555555555555', code: '123456' }), {})
    expect(other.status).toBe(400)
    expect(enqueued()).toEqual([])
  })

  it('the "app added" email renders', async () => {
    const { render } = await import('@/lib/email')
    const m = render('mfa_added', { at: '2026-12-23T10:00:00Z' }, 'ty@example.com', 'account')
    expect(m.subject).toBe('An authenticator app was added to your Kinlo account')
    expect(m.text).toContain('2026-12-23')
    expect(m.text).toContain('support@usekinlo.com')
  })
})

describe('Google sign-in', () => {
  it('a rate limit or a Supabase failure goes back to /login?error=<code>, not JSON', async () => {
    const { GET } = await import('@/app/api/auth/google/route')
    state.rateLimitIp.mockRejectedValueOnce(new HttpError(429, 'rate_limited'))
    const limited = await GET(get('/api/auth/google?intent=creator'))
    expect(limited.status).toBe(302)
    expect(limited.headers.get('location')).toBe(`${BASE}/login?error=rate_limited`)

    state.oauth.mockResolvedValueOnce({ data: { url: null }, error: { message: 'provider disabled' } })
    const down = await GET(get('/api/auth/google'))
    expect(down.headers.get('location')).toBe(`${BASE}/login?error=sign_in_unavailable`)

    state.oauth.mockRejectedValueOnce(new Error('network'))
    expect((await GET(get('/api/auth/google'))).headers.get('location')).toBe(`${BASE}/login?error=sign_in_unavailable`)
  })

  it('the chosen intent rides to the callback; anything else is dropped', async () => {
    const { GET } = await import('@/app/api/auth/google/route')
    state.oauth.mockResolvedValue({ data: { url: 'https://accounts.google.com/o' }, error: null })
    const res = await GET(get('/api/auth/google?intent=creator'))
    expect(res.headers.get('location')).toBe('https://accounts.google.com/o')
    expect(state.oauth.mock.calls[0]![0].options.redirectTo).toBe(`${BASE}/auth/callback?next=${encodeURIComponent('/signup?intent=creator')}&intent=creator`)
    await GET(get('/api/auth/google?intent=admin'))
    expect(state.oauth.mock.calls[1]![0].options.redirectTo).toBe(`${BASE}/auth/callback?next=${encodeURIComponent('/signup?intent=client')}`)
  })

  it('the callback stores a valid intent, ignores others, and never fails sign-in over it', async () => {
    const { GET } = await import('@/app/auth/callback/route')
    state.exchange.mockResolvedValue({ data: { user: { id: state.user!.id } }, error: null })
    const calls = () => state.rpc.mock.calls.filter((c) => c[0] === 'set_signup_intent')
    await GET(get('/auth/callback?code=abc&next=%2Fsignup%3Fintent%3Dcreator&intent=creator'))
    expect(calls()).toEqual([['set_signup_intent', { p_user_id: state.user!.id, p_intent: 'creator' }]])
    await GET(get('/auth/callback?code=abc&next=%2Fdashboard&intent=admin'))
    await GET(get('/auth/callback?code=abc&next=%2Fdashboard'))
    expect(calls()).toHaveLength(1)
    state.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'set_signup_intent') throw new Error('db down')
      return null
    })
    const res = await GET(get('/auth/callback?code=abc&next=%2Fdashboard&intent=client'))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${BASE}/dashboard`)
  })
})

describe('email code sign-in stores the intent', () => {
  it('with intent: stored; without: untouched', async () => {
    const { POST } = await import('@/app/api/auth/verify/route')
    state.verifyOtp.mockResolvedValue({ data: { user: { id: state.user!.id } }, error: null })
    const calls = () => state.rpc.mock.calls.filter((c) => c[0] === 'set_signup_intent')
    const res = await POST(post('/api/auth/verify', { email: 'a@example.com', code: '123456', intent: 'client' }), {})
    expect(await res.json()).toEqual({ ok: true, next: '/signup?intent=client' })
    expect(calls()).toEqual([['set_signup_intent', { p_user_id: state.user!.id, p_intent: 'client' }]])
    await POST(post('/api/auth/verify', { email: 'a@example.com', code: '123456' }), {})
    expect(calls()).toHaveLength(1)
  })
})

describe('/api/founding', () => {
  it('returns open and the real total from the database', async () => {
    const { GET } = await import('@/app/api/founding/route')
    state.rpc.mockResolvedValue({ open: 12, total: 50 })
    const res = await GET(get('/api/founding'), {})
    expect(await res.json()).toEqual({ open: 12, total: 50 })
    expect(state.rpc).toHaveBeenCalledWith('founding_status')
  })
})

describe('/api/unsubscribe POST', () => {
  it('JSON when asked for JSON, the HTML page otherwise; bad links refused either way', async () => {
    const { POST } = await import('@/app/api/unsubscribe/route')
    const { unsubscribeToken } = await import('@/lib/email')
    const t = encodeURIComponent(unsubscribeToken('jo@example.com'))
    const asJson = await POST(post(`/api/unsubscribe?t=${t}`, undefined, { accept: 'application/json' }), {})
    expect(asJson.headers.get('content-type')).toContain('application/json')
    expect(await asJson.json()).toEqual({ ok: true })
    const asPage = await POST(post(`/api/unsubscribe?t=${t}`, undefined, { accept: 'text/html' }), {})
    expect(asPage.headers.get('content-type')).toContain('text/html')
    expect(await asPage.text()).toContain('Done.')
    expect(state.upsert).toHaveBeenCalledTimes(2)
    const bad = await POST(post('/api/unsubscribe?t=bad.token', undefined, { accept: 'application/json' }), {})
    expect(bad.status).toBe(400)
  })
})

describe('/api/me', () => {
  it('asks for profile.signup_intent and creator.submitted_at', async () => {
    const { GET } = await import('@/app/api/me/route')
    await GET(get('/api/me'), {})
    expect(state.selects.find(([t]) => t === 'profiles')?.[1]).toContain('signup_intent')
    expect(state.selects.find(([t]) => t === 'creators')?.[1]).toContain('submitted_at')
  })
})

describe('session cookies', () => {
  it('httpOnly, lax, whole site; secure in production', async () => {
    const { sessionCookieOptions } = await import('@/lib/supabase-server')
    expect(sessionCookieOptions()).toEqual({ httpOnly: true, secure: false, sameSite: 'lax', path: '/' })
    vi.stubEnv('NODE_ENV', 'production')
    expect(sessionCookieOptions().secure).toBe(true)
    vi.unstubAllEnvs()
  })
})
