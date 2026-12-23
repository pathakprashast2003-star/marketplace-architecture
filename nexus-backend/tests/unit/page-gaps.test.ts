import './setup-env'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http'
import { DEFAULT_MONTHLY_CENTS, monthlyPriceCents } from '@/lib/price'
import * as S from '@/lib/schemas'

// Routes added or changed in phase 4B. Mocks: who is calling, the database, limits, Supabase clients.
const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111', email_confirmed_at: '2026-01-01' } as { id: string; email_confirmed_at?: string } | null,
  admin: true,
  rpc: vi.fn(),
  rateLimit: vi.fn(),
  adminSignUrls: vi.fn(),
  settings: [] as Array<{ key: string; value: unknown }>,
  creatorRow: null as Record<string, unknown> | null,
  selects: [] as Array<[string, string]>,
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
}))
const chain = (result: unknown, table = '') => {
  const q: Record<string, unknown> = {}
  q.select = (cols: string) => {
    state.selects.push([table, cols])
    return q
  }
  for (const m of ['eq', 'in', 'order', 'limit']) q[m] = () => q
  q.maybeSingle = async () => result
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res)
  return q
}
vi.mock('@/lib/db', () => ({
  rpc: (...a: unknown[]) => state.rpc(...a),
  adminClient: () => ({
    from: (t: string) => chain({ data: t === 'app_settings' ? state.settings : [], error: null }, t),
    storage: { from: () => ({ createSignedUrls: (...a: unknown[]) => state.adminSignUrls(...a) }) },
  }),
}))
vi.mock('@/lib/guards', () => ({
  rateLimit: (...a: unknown[]) => state.rateLimit(...a),
  rateLimitIp: async () => 'iphash',
  verifyTurnstile: async () => {},
}))
vi.mock('@/lib/supabase-server', () => ({
  serverClient: async () => ({
    from: (t: string) =>
      chain(
        t === 'creators' ? { data: state.creatorRow, error: null } : t === 'consents' ? { data: [], error: null } : { data: null, error: null },
        t,
      ),
  }),
}))

const BASE = 'https://nexus.test'
const ID = '33333333-3333-4333-8333-333333333333'
const get = (p: string) => new NextRequest(`${BASE}${p}`, { method: 'GET' })
const del = (p: string, origin: string | null = BASE) =>
  new NextRequest(`${BASE}${p}`, { method: 'DELETE', headers: origin ? { origin } : { 'sec-fetch-site': 'cross-site' } })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  state.user = { id: '11111111-1111-4111-8111-111111111111', email_confirmed_at: '2026-01-01' }
  state.admin = true
  state.rpc.mockReset().mockResolvedValue({ total: 0, items: [] })
  state.rateLimit.mockReset().mockResolvedValue(undefined)
  state.adminSignUrls.mockReset().mockResolvedValue({ data: [], error: null })
  state.settings = []
  state.creatorRow = null
  state.selects = []
})

describe('GET /api/admin/moderation', () => {
  const load = async () => (await import('@/app/api/admin/moderation/route')).GET(get('/api/admin/moderation'), {})

  it('403 for a non-admin: no database read and nothing signed', async () => {
    state.admin = false
    expect((await load()).status).toBe(403)
    expect(state.rpc).not.toHaveBeenCalled()
    expect(state.adminSignUrls).not.toHaveBeenCalled()
  })

  it('reads the queue with the admin id and signs only pending images, for 5 minutes', async () => {
    const creator = { id: ID, display_name: 'Maya Films', slug: 'maya-films', status: 'trialing' }
    state.rpc.mockResolvedValueOnce({
      media: [
        { id: 'm1', kind: 'image', storage_path: `${ID}/a.jpg`, creator },
        { id: 'm2', kind: 'video_link', storage_path: null, url: 'https://vimeo.com/1', creator },
        { id: 'm3', kind: 'image', storage_path: `${ID}/gone.jpg`, creator },
      ],
      reviews: [{ id: 'r1', creator }],
      reports: [{ id: 'p1', target_type: 'creator', creator: null }],
      claims: [],
    })
    state.adminSignUrls.mockResolvedValueOnce({ data: [{ path: `${ID}/a.jpg`, signedUrl: 'https://signed/a', error: null }, { path: `${ID}/gone.jpg`, signedUrl: null, error: 'Not found' }], error: null })
    const res = await load()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(state.rpc).toHaveBeenCalledWith('admin_moderation_queue', { p_admin_id: state.user!.id })
    expect(state.adminSignUrls).toHaveBeenCalledWith([`${ID}/a.jpg`, `${ID}/gone.jpg`], 300)
    const body = await res.json()
    expect(body.media.map((m: { signed_url: string | null }) => m.signed_url)).toEqual(['https://signed/a', null, null])
    expect(body.media[0].creator).toEqual(creator)
    expect(body.reports[0].creator).toBeNull()
    expect(body.signed_url_expires_in).toBe(300)
  })

  it('an empty queue signs nothing', async () => {
    state.rpc.mockResolvedValueOnce({ media: [], reviews: [], reports: [], claims: [] })
    expect((await load()).status).toBe(200)
    expect(state.adminSignUrls).not.toHaveBeenCalled()
  })
})

describe('GET /api/creator/reviews', () => {
  const load = async (q = '') => (await import('@/app/api/creator/reviews/route')).GET(get(`/api/creator/reviews${q}`), {})

  it('uses the signed-in id (never one from the URL), 20 a page, rate limited', async () => {
    await load('?page=3&user_id=someone')
    expect(state.rpc).toHaveBeenCalledWith('creator_reviews', { p_user_id: state.user!.id, p_limit: 20, p_offset: 40 })
    expect(state.rateLimit).toHaveBeenCalledWith(`read:creator_reviews:user:${state.user!.id}`, 120, 300)
  })

  it('401 signed out; bad page 400; non-creator is the database 403', async () => {
    state.user = null
    expect((await load()).status).toBe(401)
    state.user = { id: '11111111-1111-4111-8111-111111111111' }
    expect((await load('?page=0')).status).toBe(400)
    const { toHttpError } = await vi.importActual<typeof import('@/lib/db')>('@/lib/db')
    state.rpc.mockRejectedValueOnce(toHttpError({ code: 'P0001', message: 'not_a_creator' }))
    const res = await load()
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'not_a_creator' })
  })
})

describe('DELETE /api/creator/claims/[id]', () => {
  const run = async (id: string, origin: string | null = BASE) => (await import('@/app/api/creator/claims/[id]/route')).DELETE(del(`/api/creator/claims/${id}`, origin), ctx(id))

  it('deletes with the signed-in id and the claim id', async () => {
    state.rpc.mockResolvedValueOnce(null)
    const res = await run(ID)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(state.rpc).toHaveBeenCalledWith('delete_claim', { p_user_id: state.user!.id, p_claim_id: ID })
    expect(state.rateLimit).toHaveBeenCalledWith(`creator_edit:user:${state.user!.id}`, 60, 3600)
  })

  it('a malformed id is 404; another site cannot delete; signed out is 401', async () => {
    expect((await run('not-a-uuid')).status).toBe(404)
    expect((await run(ID, 'https://evil.example')).status).toBe(403)
    expect((await run(ID, null)).status).toBe(403)
    state.user = null
    expect((await run(ID)).status).toBe(401)
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it("someone else's claim is the database not_found, as 404", async () => {
    const { toHttpError } = await vi.importActual<typeof import('@/lib/db')>('@/lib/db')
    state.rpc.mockRejectedValueOnce(toHttpError({ code: 'P0001', message: 'not_found' }))
    expect((await run(ID)).status).toBe(404)
  })
})

describe('GET /api/saves?ids_only=1', () => {
  const load = async (q: string) => (await import('@/app/api/saves/route')).GET(get(`/api/saves${q}`), {})

  it('returns every saved id for the signed-in person', async () => {
    state.rpc.mockResolvedValueOnce({ total: 2, ids: [ID, '44444444-4444-4444-8444-444444444444'], truncated: false })
    const res = await load('?ids_only=1')
    expect(state.rpc).toHaveBeenCalledWith('list_saved_ids', { p_user_id: state.user!.id })
    expect(await res.json()).toEqual({ total: 2, ids: [ID, '44444444-4444-4444-8444-444444444444'], truncated: false })
  })

  it('ids_only=0 or absent keeps the paged cards; junk is 400; signed out 401', async () => {
    await load('?ids_only=0&page=2')
    expect(state.rpc).toHaveBeenLastCalledWith('list_saves', { p_user_id: state.user!.id, p_limit: 24, p_offset: 24 })
    expect((await load('?ids_only=yes')).status).toBe(400)
    state.user = null
    expect((await load('?ids_only=1')).status).toBe(401)
  })

  it('schema: blank means not given', () => {
    expect(S.savesQuery.parse({ ids_only: '' }).ids_only).toBe(false)
    expect(S.savesQuery.parse({ ids_only: 'true' }).ids_only).toBe(true)
    expect(S.savesQuery.parse({}).ids_only).toBe(false)
  })
})

describe('GET /api/me: price and creator submission date', () => {
  const load = async () => (await (await import('@/app/api/me/route')).GET(get('/api/me'), {})).json()

  it('price comes from app_settings.monthly_price_cents, else 1999', async () => {
    expect((await load()).price).toEqual({ monthly_cents: 1999 })
    state.settings = [{ key: 'monthly_price_cents', value: 2499 }]
    expect((await load()).price).toEqual({ monthly_cents: 2499 })
    state.settings = [{ key: 'monthly_price_cents', value: '1299' }]
    expect((await load()).price).toEqual({ monthly_cents: 1299 })
  })

  it('reads created_at for the creator (own row, RLS) and no billing period it does not store', async () => {
    state.creatorRow = { id: ID, status: 'applied', created_at: '2026-12-20T10:00:00+00:00' }
    const me = await load()
    expect(me.creator.created_at).toBe('2026-12-20T10:00:00+00:00')
    expect(state.selects.find(([t]) => t === 'creators')?.[1]).toContain('created_at')
    expect(me.billing).toBeNull()
  })

  it('bad stored prices fall back to the default', () => {
    for (const v of [null, undefined, 0, -5, 1.5, 'abc', '12.50', '', {}, [], 1e12, Number.NaN]) expect(monthlyPriceCents(v)).toBe(DEFAULT_MONTHLY_CENTS)
    expect(monthlyPriceCents(' 999 ')).toBe(999)
  })
})
