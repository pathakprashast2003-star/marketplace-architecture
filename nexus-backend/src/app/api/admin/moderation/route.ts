import type { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { adminClient, rpc } from '@/lib/db'
import { json, readJson, route } from '@/lib/http'
import { adminModeration } from '@/lib/schemas'
import { SIGNED_URL_SECONDS, signPaths } from '../../_lib/reads'

type Item = Record<string, unknown>
type Queue = { media: Array<Item & { kind: string; storage_path: string | null }>; reviews: Item[]; reports: Item[]; claims: Item[] }

// What is waiting for a person: new media, new and disputed reviews, open reports, unverified claims.
// Every item carries `creator: {id, display_name, slug, status}` (a report: the creator it is about, or
// null). Pending images come with a 5-minute signed link (`signed_url`), signed by the server only after
// the admin + MFA check; video links have signed_url null.
export const GET = route(async () => {
  const admin = await requireAdmin()
  const q = await rpc<Queue>('admin_moderation_queue', { p_admin_id: admin.id })
  const images = q.media.filter((m) => m.kind === 'image')
  const urls = await signPaths(adminClient(), images.map((m) => m.storage_path))
  return json({
    ...q,
    media: q.media.map((m) => ({ ...m, signed_url: m.kind === 'image' && m.storage_path ? (urls[m.storage_path] ?? null) : null })),
    signed_url_expires_in: SIGNED_URL_SECONDS,
  })
})

export const POST = route(async (req: NextRequest) => {
  const admin = await requireAdmin()
  const body = await readJson(req, adminModeration)
  if (body.type === 'media') {
    const path = await rpc<string | null>('moderate_media', { p_admin_id: admin.id, p_media_id: body.id, p_status: body.status })
    if (path) {
      // a removed image is deleted from storage too, not just un-listed
      const { error } = await adminClient().storage.from('media').remove([path])
      if (error) throw new Error(`storage remove failed: ${error.message}`)
    }
  }
  if (body.type === 'review') await rpc('moderate_review', { p_admin_id: admin.id, p_review_id: body.id, p_status: body.status })
  if (body.type === 'report') await rpc('handle_report', { p_admin_id: admin.id, p_report_id: body.id, p_status: body.status })
  if (body.type === 'claim') await rpc('verify_claim', { p_admin_id: admin.id, p_claim_id: body.id, p_verified: body.verified })
  return json({ ok: true })
})
