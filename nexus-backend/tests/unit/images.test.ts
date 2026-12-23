import './setup-env'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http'
import {
  IMG_BROWSER_SECONDS, IMG_CDN_SECONDS, IMG_SIGNED_SECONDS, imgSrc, isImagePath, withCardSrc, withMediaSrc, withOtherAvatar,
} from '@/lib/images'

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  rateLimitIp: vi.fn(),
  sign: vi.fn(),
}))
vi.mock('@/lib/db', () => ({
  rpc: (...a: unknown[]) => state.rpc(...a),
  adminClient: () => ({ storage: { from: () => ({ createSignedUrl: (...a: unknown[]) => state.sign(...a) }) } }),
}))
vi.mock('@/lib/guards', () => ({
  rateLimit: async () => {},
  rateLimitIp: (...a: unknown[]) => state.rateLimitIp(...a),
  verifyTurnstile: async () => {},
}))

const C = '22222222-2222-4222-8222-222222222222'
const F = '7f7e1c2a-0b1d-4c3e-9f00-123456789abc'
const GOOD = `${C}/${F}.jpg`

describe('image paths', () => {
  it('accepts exactly <uuid>/<uuid>.<jpg|png|webp> in lower case', () => {
    for (const ext of ['jpg', 'png', 'webp']) expect(isImagePath(`${C}/${F}.${ext}`)).toBe(true)
  })

  it('refuses everything else', () => {
    for (const bad of [
      null, undefined, 42, {}, '', C, `${C}/`, `/${GOOD}`, `${GOOD}/`, `${C}/${F}`, `${C}/${F}.jpeg`, `${C}/${F}.gif`,
      `${C}/${F}.svg`, `${C}/${F}.JPG`, GOOD.toUpperCase(), `${C}/${F}.jpg.png`, `${C}/x/${F}.jpg`, `../${GOOD}`,
      `${C}/../${F}.jpg`, `${C}/..${F}.jpg`, `${C}%2F${F}.jpg`, `${C}\\${F}.jpg`, ` ${GOOD}`, `${GOOD} `, `${GOOD}\n`,
      `${GOOD}?x=1`, `${C}/avatar.jpg`, `zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz/${F}.jpg`, `${C.slice(1)}/${F}.jpg`,
    ]) {
      expect(isImagePath(bad), String(bad)).toBe(false)
    }
  })

  it('imgSrc gives the route link, or null', () => {
    expect(imgSrc(GOOD)).toBe(`/api/img/${GOOD}`)
    expect(imgSrc(null)).toBeNull()
    expect(imgSrc('../etc/passwd')).toBeNull()
  })

  it('the redirect never outlives the signed link, even cached by a CDN and then a browser', () => {
    expect(IMG_CDN_SECONDS + IMG_BROWSER_SECONDS).toBeLessThan(IMG_SIGNED_SECONDS)
    expect(IMG_BROWSER_SECONDS).toBeGreaterThan(0)
  })

  it('links are short: 300 s signed, browsers 240 s, CDNs 30 s', () => {
    expect([IMG_SIGNED_SECONDS, IMG_BROWSER_SECONDS, IMG_CDN_SECONDS]).toEqual([300, 240, 30])
  })
})

describe('src fields on read answers', () => {
  it('cards: adds avatar_src/cover_src next to the paths, keeps the paths', () => {
    expect(withCardSrc({ id: 'c1', avatar_path: GOOD, cover_path: null })).toEqual({
      id: 'c1', avatar_path: GOOD, cover_path: null, avatar_src: `/api/img/${GOOD}`, cover_src: null,
    })
    // an unavailable saved card has no image fields: none are added
    expect(withCardSrc({ id: 'c2', available: false })).toEqual({ id: 'c2', available: false })
    expect(withCardSrc(null)).toBeNull()
  })

  it('gallery: images get src, video links get null', () => {
    expect(withMediaSrc({ kind: 'image', storage_path: GOOD })).toEqual({ kind: 'image', storage_path: GOOD, src: `/api/img/${GOOD}` })
    expect(withMediaSrc<Record<string, unknown>>({ kind: 'video_link', storage_path: null, url: 'https://vimeo.com/1' }).src).toBeNull()
  })

  it('inbox and thread: other.avatar_src only where other has an avatar_path; none for a creator no longer live', () => {
    expect(withOtherAvatar({ id: 'i', other: { name: 'Sam' } })).toEqual({ id: 'i', other: { name: 'Sam' } })
    expect(withOtherAvatar({ id: 'i', other: { name: 'M', avatar_path: GOOD } }).other).toEqual({ name: 'M', avatar_path: GOOD, avatar_src: `/api/img/${GOOD}` })
    expect(withOtherAvatar({ other: { avatar_path: GOOD, available: false } }).other).toMatchObject({ avatar_src: null })
    expect(withOtherAvatar({ other: { avatar_path: null } }).other).toEqual({ avatar_path: null, avatar_src: null })
  })
})

describe('GET /api/img/[...path]', () => {
  const get = (p: string) => new NextRequest(`https://nexus.test/api/img/${p}`, { method: 'GET' })
  const ctx = (p: string[]) => ({ params: Promise.resolve({ path: p }) })
  const call = async (parts: string[]) => {
    const { GET } = await import('@/app/api/img/[...path]/route')
    return GET(get(parts.join('/')), ctx(parts))
  }

  beforeEach(() => {
    state.rpc.mockReset().mockResolvedValue(true)
    state.rateLimitIp.mockReset().mockResolvedValue('iphash')
    state.sign.mockReset().mockImplementation(async (p: string) => ({ data: { signedUrl: `https://x.supabase.co/storage/v1/object/sign/media/${p}?token=t` }, error: null }))
  })

  it('allowed: 302 to a signed link, cached a little less than the link lives', async () => {
    const res = await call([C, `${F}.webp`])
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`https://x.supabase.co/storage/v1/object/sign/media/${C}/${F}.webp?token=t`)
    expect(res.headers.get('cache-control')).toBe(`public, max-age=${IMG_BROWSER_SECONDS}, s-maxage=${IMG_CDN_SECONDS}`)
    expect(state.rpc).toHaveBeenCalledWith('public_image_ok', { p_path: `${C}/${F}.webp` })
    expect(state.sign).toHaveBeenCalledWith(`${C}/${F}.webp`, IMG_SIGNED_SECONDS)
    expect(state.rateLimitIp.mock.calls[0]?.[1]).toBe('img')
  })

  it('not allowed and missing answer the same 404', async () => {
    state.rpc.mockResolvedValue(false)
    const denied = await call([C, `${F}.jpg`])
    state.rpc.mockResolvedValue(true)
    state.sign.mockResolvedValue({ data: null, error: Object.assign(new Error('Object not found'), { status: 400, statusCode: '404' }) })
    const missing = await call([C, `${F}.jpg`])
    for (const res of [denied, missing]) {
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'not_found' })
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('a bad path is refused before the database or storage is asked', async () => {
    for (const parts of [[C], [C, F], [C, `${F}.gif`], ['..', C, `${F}.jpg`], [C, '..', `${F}.jpg`], [C, 'x', `${F}.jpg`], [`${C}/${F}.jpg`], []]) {
      const res = await call(parts)
      expect(res.status, parts.join('/')).toBe(404)
    }
    expect(state.rpc).not.toHaveBeenCalled()
    expect(state.sign).not.toHaveBeenCalled()
    expect(state.rateLimitIp).not.toHaveBeenCalled()
  })

  it('?w= is accepted and ignored', async () => {
    const { GET } = await import('@/app/api/img/[...path]/route')
    const res = await GET(new NextRequest(`https://nexus.test/api/img/${GOOD}?w=400`), ctx([C, `${F}.jpg`]))
    expect(res.status).toBe(302)
    expect(state.sign).toHaveBeenCalledWith(GOOD, IMG_SIGNED_SECONDS)
  })

  it('rate limited per address: 429 with retry-after', async () => {
    state.rateLimitIp.mockRejectedValue(new HttpError(429, 'rate_limited', { 'retry-after': '300' }))
    const res = await call([C, `${F}.jpg`])
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('300')
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it('storage down is a 500, not a silent 404', async () => {
    state.sign.mockResolvedValue({ data: null, error: Object.assign(new Error('upstream'), { status: 503 }) })
    const res = await call([C, `${F}.jpg`])
    expect(res.status).toBe(500)
  })
})
