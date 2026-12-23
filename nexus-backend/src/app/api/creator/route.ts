import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { rateLimit } from '@/lib/guards'
import { HttpError, json, readJson, route } from '@/lib/http'
import { creatorPatch } from '@/lib/schemas'
import { serverClient } from '@/lib/supabase-server'
import { readLimit, SIGNED_URL_SECONDS, signPaths } from '../_lib/reads'

// Every creator column the owner is allowed to read (0003_security.sql + 0005 grants).
const OWN_COLUMNS =
  'id, slug, status, hidden_reason, canceled_reason, display_name, headline, about, category_slug, city, region, country, ' +
  'works_remote, starting_price_cents, price_on_request, portfolio_url, website_url, instagram_url, vimeo_url, youtube_url, ' +
  'tags, avatar_path, cover_path, founding_number, approved_at, reject_reason, needs_review, referral_code, created_at, updated_at'

// The signed-in creator's own profile, everything the edit page needs. Read with their own
// permissions (row-level security), so it can only ever return their own rows.
export const GET = route(async () => {
  const user = await requireUser()
  await readLimit(user.id, 'creator', 120, 300)
  const supabase = await serverClient()
  const { data: creator, error } = await supabase.from('creators').select(OWN_COLUMNS).eq('user_id', user.id).maybeSingle()
  if (error) throw new Error(`creator read failed: ${error.message}`)
  if (!creator) throw new HttpError(403, 'not_a_creator')
  const c = creator as unknown as Record<string, unknown> & { id: string; avatar_path: string | null; cover_path: string | null }
  const [services, media, claims, contact] = await Promise.all([
    supabase.from('services').select('id, kind, title, description, price_cents, price_on_request, duration_minutes, group_size, skill_level, format, sort, created_at').eq('creator_id', c.id).order('sort').order('created_at').limit(100),
    supabase.from('media').select('id, kind, storage_path, url, provider, status, sort, created_at').eq('creator_id', c.id).order('sort').order('created_at').limit(100),
    supabase.from('creator_claims').select('id, claim, verified, created_at').eq('creator_id', c.id).order('created_at').limit(50),
    supabase.from('creator_billing').select('contact_email, contact_phone').eq('creator_id', c.id).maybeSingle(),
  ])
  for (const r of [services, media, claims, contact]) if (r.error) throw new Error(`creator read failed: ${r.error.message}`)
  const mediaRows = (media.data ?? []) as Array<{ storage_path: string | null; status: string }>
  // Signed as the creator (storage policy media_owner_read), so only their own folder can be signed.
  const urls = await signPaths(supabase, [c.avatar_path, c.cover_path, ...mediaRows.filter((m) => m.status !== 'removed').map((m) => m.storage_path)])
  return json({
    creator: {
      ...c,
      avatar_url: c.avatar_path ? (urls[c.avatar_path] ?? null) : null,
      cover_url: c.cover_path ? (urls[c.cover_path] ?? null) : null,
      contact_email: contact.data?.contact_email ?? null,
      contact_phone: contact.data?.contact_phone ?? null,
    },
    services: services.data,
    media: mediaRows.map((m) => ({ ...m, signed_url: m.storage_path ? (urls[m.storage_path] ?? null) : null })),
    claims: claims.data,
    signed_url_expires_in: SIGNED_URL_SECONDS,
  })
})

// A creator edits their own profile. Only the listed fields can change; status, Founding number
// and billing can never be set from here. Big edits on a live profile go back to the review queue.
export const PATCH = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, creatorPatch)
  await rateLimit(`creator_edit:user:${user.id}`, 60, 3600)
  await rpc('update_creator_profile', { p_user_id: user.id, p_patch: body })
  return json({ ok: true })
})
