import './setup-env'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http'
import * as S from '@/lib/schemas'

// ── Mocks: who is calling, the database, rate limits and the user's Supabase client ──
const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  admin: true,
  rpc: vi.fn(),
  rateLimit: vi.fn(),
  rateLimitIp: vi.fn(),
  creatorRow: { id: '22222222-2222-4222-8222-222222222222', status: 'trialing', avatar_path: null, cover_path: null } as Record<string, unknown> | null,
  signUpload: vi.fn(),
  signUrls: vi.fn(),
  adminSignUrls: vi.fn(),
  mfa: {
    listFactors: vi.fn(),
    getAuthenticatorAssuranceLevel: vi.fn(),
    enroll: vi.fn(),
    unenroll: vi.fn(),
    challengeAndVerify: vi.fn(),
  },
}))

vi.mock('@/lib/auth', () => ({
  requireUser: async () => {
    if (!state.user) throw new HttpError(401, 'unauthenticated')
    return state.user
  },
  requireAdmin: async () => {
    if (!state.user) throw new HttpError(401, 'unauthenticated')
    if (!state.admin) throw new HttpError(403, 'forbidden')
    return state.user
  },
  isAdminRole: async () => state.admin,
}))
vi.mock('@/lib/db', () => ({
  rpc: (...a: unknown[]) => state.rpc(...a),
  adminClient: () => ({ storage: { from: () => ({ createSignedUrls: (...a: unknown[]) => state.adminSignUrls(...a) }) } }),
}))
vi.mock('@/lib/guards', () => ({
  rateLimit: (...a: unknown[]) => state.rateLimit(...a),
  rateLimitIp: (...a: unknown[]) => state.rateLimitIp(...a),
  verifyTurnstile: async () => {},
}))
vi.mock('@/lib/supabase-server', () => ({
  serverClient: async () => {
    // a chainable fake of supabase.from(table).select().eq().order().limit().maybeSingle()
    const table = (name: string) => {
      const result = name === 'creators' ? { data: state.creatorRow, error: null } : name === 'creator_billing' ? { data: null, error: null } : { data: [], error: null }
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit']) q[m] = () => q
      q.maybeSingle = async () => result
      q.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res)
      return q
    }
    return {
      from: table,
      storage: { from: () => ({ createSignedUploadUrl: (...a: unknown[]) => state.signUpload(...a), createSignedUrls: (...a: unknown[]) => state.signUrls(...a) }) },
      auth: { mfa: state.mfa },
    }
  },
}))

const URL_BASE = 'https://nexus.test'
const get = (path: string) => new NextRequest(`${URL_BASE}${path}`, { method: 'GET' })
const post = (path: string, body: unknown, origin = URL_BASE) =>
  new NextRequest(`${URL_BASE}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const ID = '33333333-3333-4333-8333-333333333333'

beforeEach(() => {
  state.user = { id: '11111111-1111-4111-8111-111111111111' }
  state.admin = true
  state.creatorRow = { id: '22222222-2222-4222-8222-222222222222', status: 'trialing', avatar_path: null, cover_path: null }
  state.rpc.mockReset().mockResolvedValue({ total: 0, items: [] })
  state.rateLimit.mockReset().mockResolvedValue(undefined)
  state.rateLimitIp.mockReset().mockResolvedValue('iphash')
  state.signUpload.mockReset().mockImplementation(async (path: string) => ({ data: { signedUrl: `https://x.supabase.co/upload/${path}?token=t`, token: 't', path }, error: null }))
  state.signUrls.mockReset().mockResolvedValue({ data: [], error: null })
  state.adminSignUrls.mockReset().mockResolvedValue({ data: [], error: null })
  for (const f of Object.values(state.mfa)) f.mockReset()
})

describe('read query schemas', () => {
  it('inbox: known statuses and roles only, pages from 1 to 500, blank means not given', () => {
    expect(S.inquiryListQuery.parse({})).toEqual({ page: 1 })
    expect(S.inquiryListQuery.parse({ as: 'client', status: 'replied', page: '3' })).toEqual({ as: 'client', status: 'replied', page: 3 })
    expect(S.inquiryListQuery.parse({ status: '', as: '' })).toEqual({ page: 1 })
    for (const bad of [{ status: 'archived' }, { as: 'admin' }, { page: '0' }, { page: '501' }, { page: '1.5' }, { page: 'x' }]) {
      expect(S.inquiryListQuery.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('thread: cursor must be a uuid, limit 1..50', () => {
    expect(S.threadQuery.parse({})).toEqual({ limit: 50 })
    expect(S.threadQuery.parse({ before: ID, limit: '10' })).toEqual({ before: ID, limit: 10 })
    for (const bad of [{ before: 'abc' }, { before: "1' or 1=1" }, { limit: '51' }, { limit: '0' }]) {
      expect(S.threadQuery.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('admin creators: status is a real creator status, q is capped', () => {
    expect(S.adminCreatorsQuery.parse({ q: '  bob@x.com ', status: 'past_due' })).toEqual({ q: 'bob@x.com', status: 'past_due', page: 1 })
    expect(S.adminCreatorsQuery.safeParse({ status: 'deleted' }).success).toBe(false)
    expect(S.adminCreatorsQuery.safeParse({ q: 'x'.repeat(255) }).success).toBe(false)
  })

  it('upload request: only JPEG/PNG/WebP up to 8 MB, nothing else in the body', () => {
    expect(S.uploadUrlRequest.parse({ content_type: 'image/png', size: 1000 })).toEqual({ content_type: 'image/png', size: 1000 })
    expect(S.uploadUrlRequest.parse({ content_type: 'image/webp', size: 8 * 1024 * 1024 }).size).toBe(8388608)
    for (const bad of [
      { content_type: 'image/gif', size: 10 },
      { content_type: 'image/svg+xml', size: 10 },
      { content_type: 'image/png', size: 8 * 1024 * 1024 + 1 },
      { content_type: 'image/png', size: 0 },
      { content_type: 'image/png', size: 1.5 },
      { content_type: 'image/png', size: 10, path: '../other/x.png' },
    ]) {
      expect(S.uploadUrlRequest.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('MFA code: exactly 6 digits and a uuid factor', () => {
    expect(S.mfaVerify.safeParse({ factor_id: ID, code: '123456' }).success).toBe(true)
    for (const code of ['12345', '1234567', '12345a', ' 123456', '', '１２３４５６']) {
      expect(S.mfaVerify.safeParse({ factor_id: ID, code }).success, code).toBe(false)
    }
    expect(S.mfaVerify.safeParse({ factor_id: 'nope', code: '123456' }).success).toBe(false)
  })

  it('the approve timestamp accepts what Postgres returns (microseconds, +00:00)', () => {
    const ok = S.adminApplication.safeParse({ action: 'approve', seen_updated_at: '2026-12-23T10:11:12.123456+00:00' })
    expect(ok.success).toBe(true)
  })
})

describe('inbox and thread routes', () => {
  it('list: uses the signed-in id, never one from the URL, and pages by 20', async () => {
    const { GET } = await import('@/app/api/inquiries/route')
    const res = await GET(get('/api/inquiries?status=new&page=2&user_id=someone-else'), {})
    expect(res.status).toBe(200)
    expect(state.rpc).toHaveBeenCalledWith('list_inquiries', { p_user_id: state.user!.id, p_as: null, p_status: 'new', p_limit: 20, p_offset: 20 })
    expect(state.rateLimit).toHaveBeenCalled()
  })

  it('list: signed out is 401 before anything runs; bad filters are 400', async () => {
    const { GET } = await import('@/app/api/inquiries/route')
    state.user = null
    expect((await GET(get('/api/inquiries'), {})).status).toBe(401)
    expect(state.rpc).not.toHaveBeenCalled()
    state.user = { id: '11111111-1111-4111-8111-111111111111' }
    expect((await GET(get('/api/inquiries?status=archived'), {})).status).toBe(400)
  })

  it('thread: a bad id is 404, not 400; a stranger gets the database not_found as 404', async () => {
    const { GET } = await import('@/app/api/inquiries/[id]/route')
    expect((await GET(get('/api/inquiries/abc'), ctx('abc'))).status).toBe(404)
    expect(state.rpc).not.toHaveBeenCalled()
    const { toHttpError } = await vi.importActual<typeof import('@/lib/db')>('@/lib/db')
    state.rpc.mockRejectedValueOnce(toHttpError({ code: 'P0001', message: 'not_found' }))
    const res = await GET(get(`/api/inquiries/${ID}`), ctx(ID))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    expect(state.rpc).toHaveBeenLastCalledWith('inquiry_thread', { p_user_id: state.user!.id, p_inquiry_id: ID, p_before: null, p_limit: 50 })
  })

  it('saves: own list only, 24 a page', async () => {
    const { GET } = await import('@/app/api/saves/route')
    await GET(get('/api/saves?page=3'), {})
    expect(state.rpc).toHaveBeenCalledWith('list_saves', { p_user_id: state.user!.id, p_limit: 24, p_offset: 48 })
  })

  it('public image links: saves, inbox and thread add *_src next to the storage paths', async () => {
    const P = `${ID}/7f7e1c2a-0b1d-4c3e-9f00-123456789abc.webp`
    state.rpc.mockResolvedValueOnce({ total: 2, items: [{ id: 'c1', avatar_path: P, cover_path: null, available: true }, { id: 'c2', available: false }] })
    const saves = await (await (await import('@/app/api/saves/route')).GET(get('/api/saves'), {})).json()
    expect(saves.items).toEqual([
      { id: 'c1', avatar_path: P, cover_path: null, available: true, avatar_src: `/api/img/${P}`, cover_src: null },
      { id: 'c2', available: false },
    ])
    state.rpc.mockResolvedValueOnce({ as: 'client', total: 1, items: [{ id: 'i1', other: { name: 'M', slug: 'm', avatar_path: P } }] })
    const inbox = await (await (await import('@/app/api/inquiries/route')).GET(get('/api/inquiries'), {})).json()
    expect(inbox.items[0].other).toEqual({ name: 'M', slug: 'm', avatar_path: P, avatar_src: `/api/img/${P}` })
    state.rpc.mockResolvedValueOnce({ as: 'client', other: { name: 'M', avatar_path: P, available: true }, messages: [] })
    const thread = await (await (await import('@/app/api/inquiries/[id]/route')).GET(get(`/api/inquiries/${ID}`), ctx(ID))).json()
    expect(thread.other.avatar_src).toBe(`/api/img/${P}`)
  })

  it('public image links: search cards and the profile (creator + gallery)', async () => {
    const P = `${ID}/7f7e1c2a-0b1d-4c3e-9f00-123456789abc.jpg`
    state.rpc.mockResolvedValueOnce([{ id: 'c1', avatar_path: null, cover_path: P, total: 1 }])
    const search = await (await (await import('@/app/api/creators/route')).GET(get('/api/creators'), {})).json()
    expect(search.results).toEqual([{ id: 'c1', avatar_path: null, cover_path: P, avatar_src: null, cover_src: `/api/img/${P}` }])
    state.rpc.mockResolvedValueOnce({
      state: 'visible', creator: { id: 'c1', avatar_path: P, cover_path: null },
      media: [{ id: 'm1', kind: 'image', storage_path: P, url: null }, { id: 'm2', kind: 'video_link', storage_path: null, url: 'https://vimeo.com/1' }],
    })
    const res = await (await import('@/app/api/creators/[slug]/route')).GET(get('/api/creators/maya-films'), { params: Promise.resolve({ slug: 'maya-films' }) })
    const page = await res.json()
    expect(page.creator).toMatchObject({ avatar_path: P, avatar_src: `/api/img/${P}`, cover_src: null })
    expect(page.media.map((m: { src: string | null }) => m.src)).toEqual([`/api/img/${P}`, null])
    expect(res.headers.get('cache-control')).toContain('s-maxage=30')
  })
})

describe('admin read routes need an admin with MFA', () => {
  const cases: Array<[string, () => Promise<Response>]> = [
    ['GET /api/admin/creators', async () => (await import('@/app/api/admin/creators/route')).GET(get('/api/admin/creators'), {})],
    ['GET /api/admin/analytics', async () => (await import('@/app/api/admin/analytics/route')).GET(get('/api/admin/analytics'), {})],
    ['GET /api/admin/applications/[id]', async () => (await import('@/app/api/admin/applications/[id]/route')).GET(get(`/api/admin/applications/${ID}`), ctx(ID))],
  ]
  for (const [name, call] of cases) {
    it(`${name}: 403 for a non-admin, with no database read`, async () => {
      state.admin = false
      const res = await call()
      expect(res.status).toBe(403)
      expect(state.rpc).not.toHaveBeenCalled()
    })
  }

  it('the admin list passes the admin id and caps the page at 50', async () => {
    const { GET } = await import('@/app/api/admin/creators/route')
    await GET(get('/api/admin/creators?q=bob&status=hidden&page=2'), {})
    expect(state.rpc).toHaveBeenCalledWith('admin_list_creators', { p_admin_id: state.user!.id, p_q: 'bob', p_status: 'hidden', p_limit: 50, p_offset: 50 })
  })

  it('applicant detail signs image links with a short expiry', async () => {
    state.rpc.mockResolvedValueOnce({
      creator: { id: ID, avatar_path: `${ID}/a.jpg`, cover_path: null, updated_at: '2026-12-23T10:11:12.123456+00:00' },
      media: [{ id: 'm1', storage_path: `${ID}/b.png` }, { id: 'm2', storage_path: null, url: 'https://youtu.be/x' }],
    })
    state.adminSignUrls.mockResolvedValueOnce({ data: [{ path: `${ID}/a.jpg`, signedUrl: 'https://signed/a', error: null }, { path: `${ID}/b.png`, signedUrl: 'https://signed/b', error: null }], error: null })
    const { GET } = await import('@/app/api/admin/applications/[id]/route')
    const res = await GET(get(`/api/admin/applications/${ID}`), ctx(ID))
    const body = await res.json()
    expect(state.adminSignUrls).toHaveBeenCalledWith([`${ID}/a.jpg`, `${ID}/b.png`], 300)
    expect(body.creator.avatar_url).toBe('https://signed/a')
    expect(body.creator.updated_at).toBe('2026-12-23T10:11:12.123456+00:00')
    expect(body.media.map((m: { signed_url: string | null }) => m.signed_url)).toEqual(['https://signed/b', null])
  })
})

describe('creator routes', () => {
  it('GET /api/creator: 403 for someone without a creator profile', async () => {
    state.creatorRow = null
    const { GET } = await import('@/app/api/creator/route')
    const res = await GET(get('/api/creator'), {})
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'not_a_creator' })
  })

  it('upload link: own folder, random name, extension from the type, made with the user session', async () => {
    const { POST } = await import('@/app/api/creator/media/upload-url/route')
    const res = await POST(post('/api/creator/media/upload-url', { content_type: 'image/webp', size: 5000 }), {})
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.storage_path).toMatch(/^22222222-2222-4222-8222-222222222222\/[0-9a-f-]{36}\.webp$/)
    expect(state.signUpload).toHaveBeenCalledWith(body.storage_path)
    expect(body.headers).toEqual({ 'content-type': 'image/webp' })
    expect(state.rateLimit).toHaveBeenCalledWith(`media_upload_url:user:${state.user!.id}`, 40, 3600)
  })

  it('upload link: refused for bad types, big files, other sites, non-creators and rejected applicants', async () => {
    const { POST } = await import('@/app/api/creator/media/upload-url/route')
    expect((await POST(post('/api/creator/media/upload-url', { content_type: 'image/gif', size: 10 }), {})).status).toBe(400)
    expect((await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 9e6 }), {})).status).toBe(400)
    expect((await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }, 'https://evil.com'), {})).status).toBe(403)
    state.creatorRow = null
    expect((await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})).status).toBe(403)
    state.creatorRow = { id: '22222222-2222-4222-8222-222222222222', status: 'rejected' }
    expect((await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})).status).toBe(409)
    expect(state.signUpload).not.toHaveBeenCalled()
  })

  it('upload link: a storage-rule refusal (file cap) is a clean 409', async () => {
    state.signUpload.mockResolvedValueOnce({ data: null, error: { message: 'new row violates row-level security policy', status: 400 } })
    const { POST } = await import('@/app/api/creator/media/upload-url/route')
    const res = await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'limit_reached' })
  })
})

describe('creator routes: storage down', () => {
  it('upload link: storage failing (5xx or no answer) is a reported 500, never "limit reached"', async () => {
    const { POST } = await import('@/app/api/creator/media/upload-url/route')
    state.signUpload.mockResolvedValueOnce({ data: null, error: { message: 'Internal Server Error', status: 500 } })
    let res = await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server_error' })
    state.signUpload.mockResolvedValueOnce({ data: null, error: { name: 'StorageUnknownError', message: 'fetch failed' } })
    res = await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})
    expect(res.status).toBe(500)
    state.signUpload.mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'))
    res = await POST(post('/api/creator/media/upload-url', { content_type: 'image/png', size: 10 }), {})
    expect(res.status).toBe(500)
  })
})

describe('admin MFA routes', () => {
  const verified = { id: ID, factor_type: 'totp', status: 'verified', created_at: 'x', updated_at: 'x' }
  const unverified = { ...verified, id: '44444444-4444-4444-8444-444444444444', status: 'unverified' }

  it('status: lists app factors and the session level', async () => {
    state.mfa.listFactors.mockResolvedValue({ data: { all: [verified] }, error: null })
    state.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    const { GET } = await import('@/app/api/auth/mfa/route')
    const body = await (await GET(get('/api/auth/mfa'), {})).json()
    expect(body).toMatchObject({ enrolled: true, current_level: 'aal1', next_level: 'aal2' })
    state.user = null
    expect((await GET(get('/api/auth/mfa'), {})).status).toBe(401)
  })

  it('enrol: refused when an app is already verified; stale unverified attempts are cleared first', async () => {
    const { POST } = await import('@/app/api/auth/mfa/enroll/route')
    state.mfa.listFactors.mockResolvedValueOnce({ data: { all: [verified] }, error: null })
    const res = await POST(post('/api/auth/mfa/enroll', undefined), {})
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'already_enrolled' })
    expect(state.mfa.enroll).not.toHaveBeenCalled()

    state.mfa.listFactors.mockResolvedValueOnce({ data: { all: [unverified] }, error: null })
    state.mfa.unenroll.mockResolvedValue({ data: {}, error: null })
    state.mfa.enroll.mockResolvedValue({ data: { id: 'f1', type: 'totp', totp: { qr_code: '<svg/>', secret: 'ABC', uri: 'otpauth://x' } }, error: null })
    const ok = await POST(post('/api/auth/mfa/enroll', undefined), {})
    const body = await ok.json()
    expect(state.mfa.unenroll).toHaveBeenCalledWith({ factorId: unverified.id })
    expect(body).toEqual({ factor_id: 'f1', qr_code: 'data:image/svg+xml;utf-8,%3Csvg%2F%3E', secret: 'ABC', uri: 'otpauth://x' })
    expect(ok.headers.get('cache-control')).toBe('no-store')
  })

  it('verify: limits are taken before the code is checked; a wrong code is a plain 400', async () => {
    const { POST } = await import('@/app/api/auth/mfa/verify/route')
    state.mfa.listFactors.mockResolvedValue({ data: { all: [verified] }, error: null })
    state.mfa.challengeAndVerify.mockResolvedValueOnce({ data: null, error: { message: 'Invalid TOTP code entered' } })
    const bad = await POST(post('/api/auth/mfa/verify', { factor_id: ID, code: '000000' }), {})
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'invalid_code' })
    expect(state.rateLimit).toHaveBeenCalledWith(`mfa_verify:user:${state.user!.id}`, 5, 60)
    expect(state.rateLimit).toHaveBeenCalledWith(`mfa_verify_h:user:${state.user!.id}`, 20, 3600)

    state.rateLimit.mockRejectedValueOnce(new HttpError(429, 'rate_limited', { 'retry-after': '60' }))
    const limited = await POST(post('/api/auth/mfa/verify', { factor_id: ID, code: '123456' }), {})
    expect(limited.status).toBe(429)
    expect(state.mfa.challengeAndVerify).toHaveBeenCalledTimes(1) // not called for the limited try

    state.mfa.challengeAndVerify.mockResolvedValueOnce({ data: { access_token: 'x' }, error: null })
    const ok = await POST(post('/api/auth/mfa/verify', { factor_id: ID, code: '123456' }), {})
    expect(await ok.json()).toEqual({ ok: true, level: 'aal2' })
  })

  it('verify: malformed codes never reach Supabase; other sites cannot post', async () => {
    const { POST } = await import('@/app/api/auth/mfa/verify/route')
    expect((await POST(post('/api/auth/mfa/verify', { factor_id: ID, code: '12345' }), {})).status).toBe(400)
    expect((await POST(post('/api/auth/mfa/verify', { factor_id: ID, code: '123456' }, 'https://evil.com'), {})).status).toBe(403)
    expect(state.mfa.challengeAndVerify).not.toHaveBeenCalled()
  })
})
