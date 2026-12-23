import type { NextRequest } from 'next/server'
import { adminClient, rpc } from '@/lib/db'
import { rateLimitIp } from '@/lib/guards'
import { json, route } from '@/lib/http'
import { IMG_BROWSER_SECONDS, IMG_CDN_SECONDS, IMG_SIGNED_SECONDS, isImagePath } from '@/lib/images'

type Ctx = { params: Promise<{ path?: string[] }> }

const notFound = () => json({ error: 'not_found' }, 404)

// Public images: GET /api/img/<creator_id>/<file>.<jpg|png|webp> (what cards and profiles give as
// avatar_src / cover_src / src). The bucket is private: this answers 302 to a 5-minute signed link
// only when the file is an approved gallery image of a live creator; an avatar or cover is always one of
// those (public_image_ok, 0009_hardening.sql). Anything else, including a file that does not exist,
// gets the same 404. Cache: browsers 240 s, CDNs 30 s (see lib/images.ts). `?w=` is accepted and ignored.
export const GET = route<Ctx>(async (req: NextRequest, ctx) => {
  const parts = (await ctx.params).path ?? []
  const path = parts.join('/')
  if (parts.length !== 2 || !isImagePath(path)) return notFound()
  await rateLimitIp(req, 'img', 1200, 300)
  if ((await rpc<boolean>('public_image_ok', { p_path: path })) !== true) return notFound()
  const { data, error } = await adminClient().storage.from('media').createSignedUrl(path, IMG_SIGNED_SECONDS)
  if (error || !data?.signedUrl) {
    // Allowed by the database but the file is gone (storage answers 400/404): same 404 as "not allowed".
    const e = error as { status?: unknown; statusCode?: unknown; code?: unknown } | null
    const status = Number(e?.status ?? e?.statusCode)
    if (status === 400 || status === 404 || e?.code === 'NoSuchKey') return notFound()
    throw new Error(`sign image url failed: ${error?.message ?? 'no data'}`)
  }
  return new Response(null, {
    status: 302,
    headers: {
      location: data.signedUrl,
      'cache-control': `public, max-age=${IMG_BROWSER_SECONDS}, s-maxage=${IMG_CDN_SECONDS}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  })
})
