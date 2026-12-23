import { after, type NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { adminClient, rpc } from '@/lib/db'
import { flushSoon } from '@/lib/email'
import { json, parseId, readJson, route } from '@/lib/http'
import { adminApplication } from '@/lib/schemas'
import { SIGNED_URL_SECONDS, signPaths } from '../../../_lib/reads'

type Ctx = { params: Promise<{ id: string }> }

type Detail = {
  creator: { avatar_path: string | null; cover_path: string | null; updated_at: string } & Record<string, unknown>
  media: Array<{ storage_path: string | null; status: string } & Record<string, unknown>>
} & Record<string, unknown>

// Everything the review panel needs about one creator (any status): profile, billing state,
// services, all media (with short-lived image links), claims, sign-in email, earlier decisions.
// Send creator.updated_at back unchanged as seen_updated_at when approving.
export const GET = route<Ctx>(async (_req, ctx) => {
  const admin = await requireAdmin()
  const id = parseId((await ctx.params).id)
  const d = await rpc<Detail>('admin_creator_detail', { p_admin_id: admin.id, p_creator_id: id })
  const urls = await signPaths(adminClient(), [d.creator.avatar_path, d.creator.cover_path, ...d.media.filter((m) => m.status !== 'removed').map((m) => m.storage_path)])
  return json({
    ...d,
    creator: {
      ...d.creator,
      avatar_url: d.creator.avatar_path ? (urls[d.creator.avatar_path] ?? null) : null,
      cover_url: d.creator.cover_path ? (urls[d.creator.cover_path] ?? null) : null,
    },
    media: d.media.map((m) => ({ ...m, signed_url: m.storage_path ? (urls[m.storage_path] ?? null) : null })),
    signed_url_expires_in: SIGNED_URL_SECONDS,
  })
})

// Approve or reject. Approval hands out the Founding number (if any are left) inside one
// locked database step and starts the free-trial clock.
export const POST = route<Ctx>(async (req: NextRequest, ctx) => {
  const admin = await requireAdmin()
  const id = parseId((await ctx.params).id)
  const body = await readJson(req, adminApplication)
  if (body.action === 'approve') {
    const out = await rpc<{ founding_number: number | null; trial_days: number }>('approve_application', {
      p_admin_id: admin.id,
      p_creator_id: id,
      p_seen_updated_at: body.seen_updated_at, // refused if the profile changed after the admin opened it
    })
    after(flushSoon)
    return json({ ok: true, ...out })
  }
  await rpc('reject_application', { p_admin_id: admin.id, p_creator_id: id, p_reason: body.reason })
  after(flushSoon)
  return json({ ok: true })
})
